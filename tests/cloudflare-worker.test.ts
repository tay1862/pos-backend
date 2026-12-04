import { describe, expect, test } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { accessSettings, verifyAccessAssertion } from "../src/infra/cloudflare-access";
import worker from "../src/worker";

const issuer = "https://supson-fixture.cloudflareaccess.com";
const aud = "a".repeat(64);
const env = {
  APP_ORIGIN: "https://supson-pos-staging.fixture.workers.dev",
  ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: aud,
  ASSETS: { fetch: async (req: Request) => new Response("asset:" + new URL(req.url).pathname) }
};
const ctx = { waitUntil() {} };

describe("Cloudflare Access boundary", () => {
  test("origin and audience must be configured, and unsigned identity never reaches the PWA", async () => {
    expect(accessSettings("https://fixture.example", aud)).toBeUndefined();
    expect(accessSettings(issuer, "invalid")).toBeUndefined();
    const denied = await worker.fetch(new Request(env.APP_ORIGIN + "/pos/", {
      headers: { "Cf-Access-Authenticated-User-Email": "owner@example.test" }
    }), env, ctx);
    expect(denied.status).toBe(403);
    const wrongOrigin = await worker.fetch(new Request("https://preview.example/pos/"), env, ctx);
    expect(wrongOrigin.status).toBe(503);
  });
  test("verifies signed claims, pinned issuer, audience and expiry", async () => {
    const pair = await generateKeyPair("RS256", { extractable: true });
    const keys = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: "fixture-rsa" }] });
    const settings = accessSettings(issuer, aud)!;
    const sign = (claims: { email?: string; audience?: string; exp?: number; iss?: string }) => new SignJWT(
      claims.email === undefined ? {} : { email: claims.email }
    ).setProtectedHeader({ alg: "RS256", kid: "fixture-rsa" })
      .setIssuedAt().setSubject("fixture-subject").setIssuer(claims.iss ?? issuer).setAudience(claims.audience ?? aud)
      .setExpirationTime(claims.exp ?? Math.floor(Date.now()/1000)+120).sign(pair.privateKey);
    expect(await verifyAccessAssertion(await sign({ email: "OWNER@EXAMPLE.TEST" }), settings, keys))
      .toEqual({ email: "owner@example.test" });
    expect(await verifyAccessAssertion(await sign({ email: "owner@example.test", audience: "b".repeat(64) }), settings, keys)).toBeUndefined();
    expect(await verifyAccessAssertion(await sign({ email: "owner@example.test", iss: "https://wrong.cloudflareaccess.com" }), settings, keys)).toBeUndefined();
    expect(await verifyAccessAssertion(await sign({ email: "owner@example.test", exp: 1 }), settings, keys)).toBeUndefined();
    expect(await verifyAccessAssertion(await sign({}), settings, keys)).toBeUndefined();
  });
});
