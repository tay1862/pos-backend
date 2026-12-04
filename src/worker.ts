import { AsyncLocalStorage } from "node:async_hooks";
import { Hono } from "hono";
import { createApp } from "./app";
import { loadConfig, type AppConfig } from "./config";
import { createDatabase, type Database } from "./db";
import type { AppDependencies } from "./http/context";
import { createLogger } from "./infra/logger";
import { accessSettings, verifyAccessAssertion } from "./infra/cloudflare-access";
import { redirectLegacyInvitation } from "./web-redirect";

type Env = {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  APP_ORIGIN?: string;
  PLATFORM_ADMIN_EMAIL?: string;
  PLATFORM_BOOTSTRAP_TOKEN?: string;
  DATABASE_URL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  HYPERDRIVE?: { connectionString: string };
};
type Context = {
  waitUntil: (work: Promise<unknown>) => void;
};

const invocation = new AsyncLocalStorage<{ db: Database; config: AppConfig; accessIdentity: { email: string } }>();
function current() {
  const entry = invocation.getStore();
  if (!entry) throw new Error("Worker request context required");
  return entry;
}
const deps: AppDependencies = {
  get config() { return current().config; },
  get accessIdentity() { return current().accessIdentity; },
  get db() { return current().db; },
  logger: createLogger("warn")
};
let api: ReturnType<typeof createApp> | undefined;
let invite: Hono | undefined;
const file = /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:html|css|js|mjs|webmanifest|json|svg|png|ico|woff2)$/;
function failure(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}
function expectedOrigin(raw: string | undefined, requestUrl: URL) {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    return parsed.origin === raw && requestUrl.origin === raw &&
      (local ? parsed.protocol === "http:" || parsed.protocol === "https:" : parsed.protocol === "https:" && parsed.hostname.endsWith(".workers.dev"))
      ? raw : undefined;
  } catch { return undefined; }
}
async function servePos(request: Request, env: Env, url: URL) {
  if (url.pathname === "/pos") return new Response(null, { status: 308, headers: { Location: "/pos/" } });
  if (request.method !== "GET" && request.method !== "HEAD") return failure(405, "method_not_allowed", "Method not allowed");
  const relative = url.pathname.slice(5);
  if (relative && !file.test(relative)) return failure(404, "not_found", "Not found");
  // Static assets are served through this Access-protected entry point.
  url.pathname = "/" + (relative || "index.html");
  const assetHeaders = new Headers();
  for (const key of ["If-None-Match", "If-Modified-Since", "Accept-Encoding"]) {
    const value = request.headers.get(key);
    if (value) assetHeaders.set(key, value);
  }
  const asset = await env.ASSETS.fetch(new Request(url.href, { method: request.method, headers: assetHeaders }));
  const reply = new Response(asset.body, asset);
  reply.headers.set("Cache-Control", "no-cache, private");
  reply.headers.set("X-Content-Type-Options", "nosniff");
  reply.headers.set("Referrer-Policy", "no-referrer");
  return reply;
}
export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    const origin = expectedOrigin(env.APP_ORIGIN, url);
    if (!origin) return failure(503, "worker_configuration_required", "Configure the exact staging origin");
    // Access protects the route, but the static asset router may not forward
    // native ctx.access. Verify the signed assertion, issuer and audience here.
    const access = accessSettings(env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
    if (!access) return failure(503, "worker_configuration_required", "Configure the staging Access issuer and audience");
    const identity = await verifyAccessAssertion(request.headers.get("Cf-Access-Jwt-Assertion"), access);
    if (!identity) return failure(403, "cloudflare_access_required", "Cloudflare Access authentication is required");

    if (url.pathname === "/pos" || url.pathname.startsWith("/pos/")) return servePos(request, env, url);
    if (url.pathname === "/invitations") {
      invite ??= new Hono().get("/invitations", redirectLegacyInvitation);
      return invite.fetch(request);
    }
    if (url.pathname === "/") return new Response(null, { status: 302, headers: { Location: "/pos/" } });
    if (url.pathname === "/api/v1/sync/events/stream") {
      return failure(501, "stream_not_available", "Worker staging uses polling instead of streaming");
    }
    if (!url.pathname.startsWith("/api/")) return failure(404, "not_found", "Not found");

    const databaseUrl = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
    if (!databaseUrl) return failure(503, "database_configuration_required", "Staging PostgreSQL is not configured");
    let config: AppConfig;
    try {
      config = loadConfig({
        NODE_ENV: "production", APP_ORIGIN: origin, INVITATION_BASE_URL: origin + "/invitations",
        PLATFORM_ADMIN_EMAIL: env.PLATFORM_ADMIN_EMAIL, PLATFORM_BOOTSTRAP_TOKEN: env.PLATFORM_BOOTSTRAP_TOKEN,
        DATABASE_URL: databaseUrl,
        DATABASE_SSL: env.HYPERDRIVE ? "false" : "true"
      });
      if (!["postgres:", "postgresql:"].includes(new URL(databaseUrl).protocol)) throw new Error();
    } catch { return failure(503, "worker_configuration_required", "Staging secrets or origin are not configured"); }

    const db = createDatabase(config, { max: 1, prepare: false, verifyTls: !env.HYPERDRIVE });
    try {
      return await invocation.run({ db, config, accessIdentity: identity }, () => {
        api ??= createApp(deps);
        return api.fetch(request);
      });
    } finally {
      ctx.waitUntil(db.$client.end({ timeout: 2 }).catch(() => undefined));
    }
  }
};
