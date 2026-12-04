import type { MiddlewareHandler } from "hono";

// Preserve the browser's fragment on a plain redirect. Convert old query URLs
// to a fragment so the invitation token is not sent with the next HTTP request.
export const redirectLegacyInvitation: MiddlewareHandler = async (c) => {
  const token = new URL(c.req.url).searchParams.get("token");
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  if (token && token.length <= 512) {
    return c.redirect("/pos/#" + new URLSearchParams({ token }).toString(), 302);
  }
  return c.redirect("/pos/", 302);
};
