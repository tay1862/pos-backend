import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db";

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function disposable(name: string, user: string) {
  const url = new URL(env(name));
  assert.equal(url.protocol, "postgres:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, user);
  assert.match(url.pathname, /^\/supson_pilot_[0-9]+$/);
  assert.match(url.port, /^\d+$/);
  assert.equal(url.search, "");
  assert.equal(url.hash, "");
  return url;
}
const source = disposable("PILOT_SOURCE_ADMIN_URL", "pilot_admin");
const target = disposable("PILOT_TARGET_ADMIN_URL", "pilot_admin");
const sourceRuntime = disposable("PILOT_SOURCE_RUNTIME_URL", "pilot_runtime");
const targetRuntime = disposable("PILOT_TARGET_RUNTIME_URL", "pilot_runtime");
assert.notEqual(source.port, target.port, "Restore to the independent temporary cluster");
for (const [admin, runtime] of [[source, sourceRuntime], [target, targetRuntime]] as const) {
  assert.equal(admin.port, runtime.port);
  assert.equal(admin.pathname, runtime.pathname);
}
const archivePath = resolve(env("PILOT_ARCHIVE_PATH"));

async function run(args: string[]) {
  const started = performance.now();
  const exitCode = await Bun.spawn(args, { stdout: "inherit", stderr: "inherit" }).exited;
  if (exitCode !== 0) throw new Error(`PostgreSQL archive tool exited with code ${exitCode}`);
  return Math.round(performance.now() - started);
}

async function syntheticOrganization(admin: URL) {
  const sql = postgres(admin.href, { max: 1 });
  try {
    const rows = await sql<{ id: string; slug: string }[]>`select id, slug from organizations`;
    assert.equal(rows.length, 1, "Expected only the synthetic organization");
    assert.equal(rows[0]?.slug, "supson-pilot-qa");
    if (!rows[0]) throw new Error("Synthetic organization not found");
    return rows[0].id;
  } finally {
    await sql.end();
  }
}

async function snapshot(runtime: URL, organizationId: string) {
  const sql = postgres(runtime.href, { max: 1 });
  try {
    const [role] = await sql<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      select rolsuper, rolbypassrls from pg_roles where rolname = current_user
    `;
    assert.deepEqual({ rolsuper: role?.rolsuper, bypassRls: role?.rolbypassrls }, { rolsuper: false, bypassRls: false });
    const [unscoped] = await sql<{ bills: number }[]>`select count(*)::int as bills from bills`;
    assert.equal(unscoped?.bills, 0, "Unscoped runtime must not see fixture bills");
    return await sql.begin(async (tx) => {
      await tx`select set_config('app.current_organization_id', ${organizationId}, true), set_config('app.platform_admin', 'false', true)`;
      const issued = await tx`
        select id, ticket_id, number, currency, total::text
        from bills
        where organization_id = ${organizationId} and status = 'ISSUED'
        order by id
      `;
      const tender = await tx`
        select id, bill_id, currency, method, amount::text
        from payments where organization_id = ${organizationId} order by id
      `;
      const totals = await tx`
        with b as (
          select count(*)::int as bills, coalesce(sum(total), 0)::numeric(20,6) as gross
          from bills where organization_id = ${organizationId} and status = 'ISSUED'
        ), p as (
          select count(*)::int as payments, coalesce(sum(amount), 0)::numeric(20,6) as receipts
          from payments where organization_id = ${organizationId}
        ), r as (
          select count(*)::int as refunds, coalesce(sum(amount), 0)::numeric(20,6) as refunds_value
          from refunds where organization_id = ${organizationId} and status = 'COMPLETED'
        )
        select b.bills, p.payments, r.refunds, b.gross::text as gross,
          p.receipts::text as receipts, r.refunds_value::text as refunds_value,
          (p.receipts - r.refunds_value)::text as net_tender
        from b cross join p cross join r
      `;
      const tendersByMethod = await tx`
        select currency, method, coalesce(sum(amount), 0)::numeric(20,6)::text as amount, count(*)::int as count
        from payments where organization_id = ${organizationId}
        group by currency, method order by currency, method
      `;
      const audit = await tx`
        select id, actor_user_id, entity_id, entity_type, action
        from audit_logs where organization_id = ${organizationId} order by id
      `;
      const tickets = await tx`
        select id, number, label, status from tickets
        where organization_id = ${organizationId} order by id
      `;
      return { issued, tender, totals: totals[0], tendersByMethod, audit, tickets };
    });
  } finally {
    await sql.end();
  }
}

const organizationId = await syntheticOrganization(source);
const before = await snapshot(sourceRuntime, organizationId);
const withBrowser = process.env.SUPSON_PILOT_BROWSER === "1";
const expectedRows = withBrowser ? 2 : 1;
const expectedGross = withBrowser ? "140000.000000" : "105000.000000";
assert.deepEqual({ ...before.totals }, {
  bills: expectedRows, payments: expectedRows, refunds: 0, gross: expectedGross,
  receipts: expectedGross, refunds_value: "0.000000", net_tender: expectedGross,
});
assert.deepEqual(before.tendersByMethod.map((row) => ({ ...row })), [
  { currency: "LAK", method: "CASH", amount: expectedGross, count: expectedRows },
]);
assert.equal(before.tickets.filter((ticket) => ticket.status === "CLOSED").length, expectedRows);

const dumpMs = await run([env("PILOT_DUMP_BIN"), "--format=custom", "--no-owner", "--no-password", "--file", archivePath, "--dbname", source.href]);
const bytes = (await stat(archivePath)).size;
assert.ok(bytes > 0, "A nonempty archive must be written");
const checksum = new Bun.CryptoHasher("sha256").update(await Bun.file(archivePath).arrayBuffer()).digest("hex");
const restoreMs = await run([env("PILOT_RESTORE_BIN"), "--exit-on-error", "--single-transaction", "--no-owner", "--no-password", "--dbname", target.href, archivePath]);
assert.equal(await syntheticOrganization(target), organizationId);
const after = await snapshot(targetRuntime, organizationId);
assert.deepEqual(after, before, "Audit, ticket IDs, labels, issued bills, and tender must match after restore");

const config = loadConfig({
  NODE_ENV: "test", DATABASE_URL: targetRuntime.href, DATABASE_SSL: "false", APP_ORIGIN: "http://127.0.0.1",
  PLATFORM_ADMIN_EMAIL: "platform@supson-pilot.example", INVITATION_BASE_URL: "http://127.0.0.1/invitations",
});
const restoredDb = createDatabase(config);
try {
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const app = createApp({ config, db: restoredDb, logger });
  assert.equal((await app.request("/api/v1/ready")).status, 200);
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: config.APP_ORIGIN },
    body: JSON.stringify({ email: "cashier@supson-pilot.example", password: "Supson-pilot-test-orders-only" }),
  });
  assert.equal(login.status, 200, "Synthetic cashier can authenticate against restored data");
  const cookie = login.headers.get("Set-Cookie")?.split(";")[0];
  assert.ok(cookie, "Restored cashier login produces a session cookie");
  const list = await app.request("/api/v1/tickets?status=CLOSED", {
    headers: { Cookie: cookie, "X-Organization-Id": organizationId },
  });
  assert.equal(list.status, 200, "Restored cashier retains scoped read access");
  const body = (await list.json()) as { data: { id: string }[] };
  assert.deepEqual(body.data.map(({ id }) => id).sort(), before.tickets.filter((ticket) => ticket.status === "CLOSED").map(({ id }) => id).sort());
} finally {
  await restoredDb.$client.end({ timeout: 2 });
}

console.log(JSON.stringify({
  result: "PASS",
  database: "two disposable PostgreSQL clusters on loopback",
  archiveBytes: bytes, archiveSha256: checksum, dumpMs, restoreMs,
  totals: after.totals, tendersByMethod: after.tendersByMethod,
  restoredTickets: after.tickets.length, matchedAuditEvents: after.audit.length, restoredCashierApi: "PASS",
}, null, 2));
