import { serveStatic } from "hono/bun";
import type { MiddlewareHandler } from "hono";

/**
 * Publish only the user-facing PWA assets. Keep the project root and API routes
 * outside the static server; keep the service worker scoped to /pos/.
 */
export const pilotWebAssets: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path === "/pos") return c.redirect("/pos/", 308);
  const relative = path.slice("/pos/".length);
  if (relative && !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:html|css|js|mjs|webmanifest|json|svg|png|ico|woff2)$/.test(relative)) {
    return c.notFound();
  }
  c.header("Cache-Control", "no-cache");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  return serveStatic({
    root: "./web",
    rewriteRequestPath: () => "/" + (relative || "index.html"),
  })(c, next);
};
