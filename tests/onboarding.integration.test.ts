import { expect, test } from "bun:test";
import { pilotRolePermissions } from "../src/domain/permissions";
import { and, eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db";
import { setRlsContext } from "../src/db/rls";
import { invitations } from "../src/db/schema";
import type { Logger } from "../src/infra/logger";

const databaseUrl = process.env.SUPSON_PILOT_DATABASE_URL;
const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const platform = "platform@supson-pilot.example";
const existingPassword = "Supson-pilot-test-orders-only";
const bootstrapToken = "synthetic-bootstrap-token-onboarding-test-only";
const ownerPassword = "onboarding-owner-test-only";
const staffPassword = "onboarding-staff-test-only";
const origin = "http://127.0.0.1";
type Invite = { id: string; url: string; email: string };
type Org = { organization: { id: string }; ownerInvitation: Invite };

function inviteToken(invite: Invite) {
  const url = new URL(invite.url);
  expect(url.searchParams.has("token")).toBe(false);
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  if (!token) throw new Error("Invitation did not carry a fragment token");
  return token;
}

if (!databaseUrl) {
  test.skip("onboarding HTTP and database controls (run scripts/pilot-postgres.sh)", () => {});
} else {
  const database = new URL(databaseUrl);
  if (database.hostname !== "127.0.0.1" || !/^\/supson_pilot_[a-z0-9]+$/.test(database.pathname)) {
    throw new Error("Onboarding tests require a disposable loopback database");
  }
  test("fresh owner and scoped staff activation with one-time, identity-bound invitations", async () => {
    const config = loadConfig({
      NODE_ENV: "test", DATABASE_URL: databaseUrl, DATABASE_SSL: "false", APP_ORIGIN: origin,
      PLATFORM_ADMIN_EMAIL: platform, INVITATION_BASE_URL: origin + "/pos/", PLATFORM_BOOTSTRAP_TOKEN: bootstrapToken
    });
    const db = createDatabase(config);
    const app = createApp({ config, db, logger });
    type Args = { method?: string; cookie?: string; org?: string; body?: object };
    async function request<T = unknown>(path: string, args: Args = {}) {
      const headers = new Headers({ Origin: origin });
      if (args.cookie) headers.set("Cookie", args.cookie);
      if (args.org) headers.set("X-Organization-Id", args.org);
      if (args.body) headers.set("Content-Type", "application/json");
      const response = await app.request(origin + "/api/v1" + path, {
        method: args.method ?? (args.body ? "POST" : "GET"), headers,
        ...(args.body ? { body: JSON.stringify(args.body) } : {})
      });
      const payload = await response.json() as { data: T; error?: { code: string } };
      return { ...payload, status: response.status, headers: response.headers, cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
    }
    async function login(email: string, password: string) {
      const result = await request("/auth/login", { body: { email, password } });
      expect(result.status).toBe(200);
      if (!result.cookie) throw new Error("Login did not produce a session");
      return result.cookie;
    }
    const suffix = crypto.randomUUID().slice(0, 8);
    const ownerEmail = `owner-${suffix}@supson-pilot.example`;
    const staffEmail = `staff-${suffix}@supson-pilot.example`;
    try {
      const adminLogin = await request("/auth/login", { body: { email: platform, password: existingPassword } });
      const bootstrapBody = { email: platform, name: "Platform QA", password: existingPassword };
      expect((await request("/platform/bootstrap-admin", { body: bootstrapBody })).status).toBe(403);
      expect((await request("/platform/bootstrap-admin", { body: { ...bootstrapBody, bootstrapToken: "wrong-secret-value" } })).status).toBe(403);
      const bootstrap = await request("/platform/bootstrap-admin", { body: { ...bootstrapBody, bootstrapToken } });
      expect(bootstrap.status).toBe(adminLogin.status === 401 ? 201 : 409);
      expect(JSON.stringify(bootstrap.data ?? bootstrap.error)).not.toContain(bootstrapToken);
      const admin = await login(platform, existingPassword);
      const create = async <T>(path: string, args: Args) => {
        const result = await request<T>(path, args);
        if (result.status !== 201) throw new Error(`${path}: expected 201, got ${result.status} (${result.error?.code})`);
        return result;
      };
      const primary = await create<Org>("/platform/organizations", { cookie: admin,
        body: { name: "Onboarding test", slug: "onboarding-" + suffix, ownerName: "Owner", ownerEmail } });
      expect(primary.headers.get("Cache-Control")).toBe("no-store");
      const org = primary.data.organization.id;
      const originalOwnerToken = inviteToken(primary.data.ownerInvitation);
      const replacement = await create<Invite>(`/platform/organizations/${org}/owner-invitations`, { cookie: admin, method: "POST" });
      const ownerToken = inviteToken(replacement.data);
      expect(ownerToken).not.toBe(originalOwnerToken);
      expect((await request("/auth/login", { body: { email: ownerEmail, password: ownerPassword } })).status).toBe(401);
      const accept = (token: string, email: string, fields: { name?: string; password?: string } = {}, cookie?: string) =>
        request<{ user: { email: string }; accepted: boolean }>("/auth/accept-invitation", {
          ...(cookie ? { cookie } : {}), body: { token, email, ...fields }
        });
      expect((await accept(originalOwnerToken, ownerEmail, { name: "Owner", password: ownerPassword })).status).toBe(409);
      expect((await accept(ownerToken, staffEmail, { name: "Mismatch", password: ownerPassword })).status).toBe(404);
      expect((await accept(ownerToken, ownerEmail)).error?.code).toBe("invitation_credentials_required");

      const activated = await Promise.all([
        accept(ownerToken, ownerEmail.toUpperCase(), { name: "Owner", password: ownerPassword }),
        accept(ownerToken, ownerEmail, { name: "Owner", password: ownerPassword })
      ]);
      expect(activated.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(activated.find(({ status }) => status === 200)?.cookie).toBeUndefined();
      const owner = await login(ownerEmail, ownerPassword);
      expect((await request(`/platform/organizations/${org}/owner-invitations`, { cookie: admin, method: "POST" })).status).toBe(409);
      expect((await request<Array<{ id: string; isOwner: boolean }>>("/organizations", { cookie: owner })).data)
        .toEqual([expect.objectContaining({ id: org, isOwner: true })]);

      const main = (await create<{ id: string }>("/locations", { org, cookie: owner, body: { name: "Main", code: "main" } })).data.id;
      const extra = (await create<{ id: string }>("/locations", { org, cookie: owner, body: { name: "Secondary", code: "other" } })).data.id;
      const role = (await create<{ id: string }>("/roles", { org, cookie: owner, body: { name: "Waiter", permissionCodes: ["tickets.view", "tickets.create"] } })).data.id;
      const choices = { locationIds: [main], roleIds: [role] };
      const makeStaff = (email: string) => create<Invite>("/staff-invitations", { org, cookie: owner, body: { email, displayName: "Waiter", ...choices } });
      const original = await makeStaff(staffEmail);
      const retryIssue = await request("/staff-invitations", { org, cookie: owner, body: { email: staffEmail, displayName: "Waiter", ...choices } });
      expect(retryIssue.error?.code).toBe("invitation_pending");
      const statusList = await request<Array<Invite & { status: string }>>("/staff-invitations", { org, cookie: owner });
      expect(statusList.data).toHaveLength(1);
      expect(statusList.data[0]?.status).toBe("PENDING");
      expect(statusList.data[0]?.url).toBeUndefined();

      const revoked = await request(`/staff-invitations/${original.data.id}`, { org, cookie: owner, method: "DELETE" });
      expect(revoked.status).toBe(200);
      expect((await accept(inviteToken(original.data), staffEmail, { name: "Waiter", password: staffPassword })).status).toBe(409);
      const staffInvite = await makeStaff(staffEmail);
      expect((await accept(inviteToken(staffInvite.data), staffEmail, { name: "Waiter", password: staffPassword })).status).toBe(200);
      const staff = await login(staffEmail, staffPassword);
      const staffLocations = await request<Array<{ id: string }>>("/locations", { org, cookie: staff });
      expect(staffLocations.data.map(({ id }) => id)).toEqual([main]);
      const effective = await request<{ permissions: string[] }>("/organization", { org, cookie: staff });
      expect(effective.data.permissions.sort()).toEqual([...pilotRolePermissions.Waiter].sort());
      expect((await request("/tickets?locationId=" + extra, { org, cookie: staff })).status).toBe(403);
      expect((await request("/staff-invitations", { org, cookie: staff })).status).toBe(403);

      const expiredEmail = `expired-${suffix}@supson-pilot.example`;
      const expired = await makeStaff(expiredEmail);
      await db.transaction(async (tx) => {
        await setRlsContext(tx, { organizationId: org, local: true });
        await tx.update(invitations).set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(and(eq(invitations.organizationId, org), eq(invitations.id, expired.data.id)));
      });
      expect((await accept(inviteToken(expired.data), expiredEmail, { name: "Expired", password: staffPassword })).status).toBe(410);

      const secondary = await create<Org>("/platform/organizations", { cookie: admin, body: {
        name: "Second onboarding organization", slug: "second-" + suffix, ownerName: "Existing account", ownerEmail: staffEmail
      } });
      const existingToken = inviteToken(secondary.data.ownerInvitation);
      const untouchedPassword = "not-the-current-account-password";
      expect((await accept(existingToken, staffEmail, { name: "Ignored", password: untouchedPassword })).status).toBe(401);
      expect((await accept(existingToken, staffEmail, {}, owner)).status).toBe(401);
      expect((await accept(existingToken, staffEmail, { name: "Ignored", password: untouchedPassword }, staff)).data.user.email).toBe(staffEmail);
      expect((await request("/auth/login", { body: { email: staffEmail, password: untouchedPassword } })).status).toBe(401);
      await login(staffEmail, staffPassword);
      const otherOrg = secondary.data.organization.id;
      const foreignLocation = (await create<{ id: string }>("/locations", { org: otherOrg, cookie: staff,
        body: { name: "Foreign", code: "foreign" } })).data.id;
      expect((await request("/staff-invitations", { org, cookie: owner, body: {
        email: `foreign-${suffix}@supson-pilot.example`, displayName: "Invalid", locationIds: [foreignLocation], roleIds: [role]
      } })).error?.code).toBe("location_not_found");
      const audit = await request<Array<{ action: string; entityId: string; metadata: { roleIds?: string[]; locationIds?: string[] } }>>("/audit-logs", { org, cookie: owner });
      expect(audit.data).toContainEqual(expect.objectContaining({
        action: "UPDATE", entityId: staffInvite.data.id,
        metadata: expect.objectContaining({ roleIds: [role], locationIds: [main] })
      }));
      const employees = await request<Array<{ id: string; displayName: string; active: boolean }>>("/employees", { org, cookie: owner });
      const activeWaiter = employees.data.find((employee) => employee.displayName === "Waiter" && employee.active);
      if (!activeWaiter) throw new Error("Active waiter was not visible to owner");
      expect((await request(`/employees/${activeWaiter.id}/deactivate`, {
        org, cookie: owner, body: { reason: "Synthetic offboarding control test" }
      })).status).toBe(200);
      expect((await request("/locations", { org, cookie: staff })).status).toBe(403);
      expect((await request("/locations", { org: otherOrg, cookie: staff })).status).toBe(200);
      expect((await request<Array<{ id: string }>>("/organizations", { cookie: staff })).data.map(({ id }) => id)).toEqual([otherOrg]);
    } finally {
      await db.$client.end({ timeout: 2 });
    }
  }, 30_000);
}
