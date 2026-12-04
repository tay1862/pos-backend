import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const memo = new Map<string, JWTVerifyGetKey>();

export function accessSettings(teamDomain: string | undefined, audience: string | undefined) {
  const team = teamDomain?.trim().toLowerCase().replace(/\/$/, "");
  if (!team || !/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(team)) return undefined;
  if (!audience || !/^[a-f0-9]{64}$/i.test(audience)) return undefined;
  return { issuer: team, audience };
}

export async function verifyAccessAssertion(
  assertion: string | null,
  settings: NonNullable<ReturnType<typeof accessSettings>>,
  trustedKeys?: JWTVerifyGetKey
): Promise<{ email: string } | undefined> {
  if (!assertion || assertion.length > 16_384 || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(assertion)) return undefined;
  try {
    let keys = trustedKeys ?? memo.get(settings.issuer);
    if (!keys) {
      keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", settings.issuer), {
        timeoutDuration: 2500, cacheMaxAge: 300000, cooldownDuration: 30000
      });
      if (memo.size >= 4) memo.clear();
      memo.set(settings.issuer, keys);
    }
    const { payload } = await jwtVerify(assertion, keys, {
      issuer: settings.issuer, audience: settings.audience, algorithms: ["RS256"], requiredClaims: ["exp", "iat", "sub", "email"], clockTolerance: 5
    });
    // Service tokens do not present an authenticated end-user email.
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { email } : undefined;
  } catch {
    return undefined;
  }
}
