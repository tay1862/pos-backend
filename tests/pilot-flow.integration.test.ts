import { expect, test } from "bun:test";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db";
import { setRlsContext } from "../src/db/rls";
import type { Logger } from "../src/infra/logger";
import { pilotWebAssets } from "../src/web";

const url = process.env.SUPSON_PILOT_DATABASE_URL;

const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: (message, details) => { if (process.env.SUPSON_PILOT_BROWSER === "1") console.error(message, details); } };
const password = "Supson-pilot-test-orders-only";
const adminEmail = "platform@supson-pilot.example";
const ownerEmail = "owner@supson-pilot.example";
type Versioned = { id: string; version: number };
type Ticket = Versioned & { label: string; status: string };
type Job = { id: string; ticketId: string; ticketLabel: string };
type Item = Versioned & { kitchenJobId: string; quantity: string; status: string };
type JobList = { jobs: Job[]; items: Item[] };

if (!url) {
  test.skip("pilot HTTP workflow (run scripts/pilot-postgres.sh)", () => {});
} else {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" || !/^\/supson_pilot_[a-z0-9]+$/.test(parsed.pathname)) {
    throw Error("Pilot test must use a disposable loopback database named supson_pilot_*");
  }
  test("pilot runtime: Lao ticket, waiter/kitchen/manager roles, portions, rename, cash retry and close", async () => {
    const web = new Hono();
    const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: web.fetch });
    const origin = http.url.origin;
    const config = loadConfig({
      NODE_ENV: "test", DATABASE_URL: url, DATABASE_SSL: "false", APP_ORIGIN: origin,
      PLATFORM_ADMIN_EMAIL: adminEmail, INVITATION_BASE_URL: `${origin}/invite`
    });
    const db = createDatabase(config);
    const app = createApp({ config, db, logger });
    web.get("/pos", pilotWebAssets);
    web.get("/pos/*", pilotWebAssets);
    web.route("/", app);
    let organizationId = "";
    const request = async <T>(path: string, options: { method?: string; auth?: string; body?: object; key?: string; status?: number } = {}) => {
      const headers = new Headers({ Origin: origin });
      if (organizationId) headers.set("X-Organization-Id", organizationId);
      if (options.auth) headers.set("Cookie", options.auth);
      if (options.key) headers.set("Idempotency-Key", options.key);
      if (options.body) headers.set("Content-Type", "application/json");
      const opts: RequestInit = { method: options.method ?? (options.body ? "POST" : "GET"), headers };
      if (options.body) opts.body = JSON.stringify(options.body);
      const response = await fetch(`${http.url.origin}/api/v1${path}`, opts);
      const reply = await response.json() as { data: T; error?: { code: string } };
      if (response.status !== (options.status ?? 200)) {
        throw new Error(`${opts.method} ${path}: expected ${options.status ?? 200}, got ${response.status} (${reply.error?.code ?? "no error code"})`);
      }
      return { data: reply.data, error: reply.error, cookie: response.headers.get("Set-Cookie")?.split(";")[0] };
    };
    const login = async (email: string) => {
      const { cookie } = await request("/auth/login", { body: { email, password } });
      if (!cookie) throw new Error("Login failed to produce session cookie");
      return cookie;
    };
    try {
      await request("/ready");
      await request("/platform/bootstrap-admin", { body: { email: adminEmail, name: "Platform QA", password }, status: 201 });
      const admin = await login(adminEmail);
      const org = (await request<{ organization: { id: string }; ownerInvitation: { url: string } }>("/platform/organizations", {
        auth: admin, body: { name: "Supson pilot QA", slug: "supson-pilot-qa", ownerEmail, ownerName: "Owner QA" }, status: 201
      })).data;
      organizationId = org.organization.id;
      async function activate(url: string, email: string, name: string) {
        const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
        if (!token) throw new Error("No pilot account invitation token");
        await request("/auth/accept-invitation", { body: { token, email, name, password } });
        return login(email);
      }
      const owner = await activate(org.ownerInvitation.url, ownerEmail, "Owner QA");
      const create = async <T>(path: string, body: object) => (await request<T>(path, { auth: owner, body, status: 201 })).data;
      const location = await create<Versioned>("/locations", { name: "Kanghan test", code: "main" });

      async function staff(name: string, permissionCodes: string[]) {
        const email = `${name.toLowerCase()}@supson-pilot.example`;
        const role = await create<Versioned>("/roles", { name, permissionCodes });
        const invite = await create<{ url: string }>("/staff-invitations", { displayName: name, email, locationIds: [location.id], roleIds: [role.id] });
        return activate(invite.url, email, name);
      }

      const waiter = await staff("Waiter", ["catalog.view", "tickets.create", "tickets.view", "tickets.update", "kitchen.dispatch", "kitchen.view", "kitchen.serve"]);
      const kitchen = await staff("Kitchen", ["kitchen.view", "kitchen.update"]);
      const manager = await staff("Manager", ["tickets.view", "tickets.close", "payments.create"]);
      const unit = await create<Versioned>("/catalog/units", { code: "dish", name: "ຈານ", symbol: "ຈານ" });
      const category = await create<Versioned>("/catalog/categories", { name: "ອາຫານ", code: "meal" });
      const product = await create<Versioned>("/catalog/products", { name: "ເຂົ້າຜັດ", type: "PREPARED", categoryId: category.id });
      const variant = await create<Versioned>("/catalog/variants", { productId: product.id, unitId: unit.id, name: "ເຂົ້າຜັດ" });
      const prices = await create<Versioned>("/catalog/price-lists", { name: "ລາຄາຮ້ານ", currency: "LAK", default: true });
      await create("/catalog/price-list-items", { priceListId: prices.id, variantId: variant.id, price: "35000" });
      const station = await create<Versioned>("/kitchen-stations", { locationId: location.id, name: "ຄົວ", code: "hot" });
      await request("/kitchen-routing", { auth: owner, method: "PUT", body: { locationId: location.id, categoryId: category.id, stationId: station.id } });
      const employees = (await request<Array<{ id: string; displayName: string }>>("/employees", { auth: owner })).data;
      const kitchenStaff = employees.find((employee) => employee.displayName === "Kitchen");
      if (!kitchenStaff) throw new Error("No kitchen staff account");
      await request(`/employees/${kitchenStaff.id}/kitchen-stations`, { auth: owner, method: "PUT", body: { stationIds: [station.id] } });

      const { ticket, order } = (await request<{ ticket: Ticket; order: Versioned }>("/tickets", { auth: waiter,
        body: { locationId: location.id, context: "DINE_IN", label: "ໂຕະສວນ 07" }, status: 201
      })).data;
      expect(ticket.label).toBe("ໂຕະສວນ 07");
      const line = (await request<Versioned>(`/orders/${order.id}/items`, {
        auth: waiter, body: { variantId: variant.id, quantity: "2" }, status: 201
      })).data;
      const dispatch = (await request<{ job: Job }>(`/orders/${order.id}/kitchen-dispatches`, {
        auth: waiter, body: { stationId: station.id, items: [{ orderItemId: line.id, quantity: "2" }] },
        key: "kitchen-round-1", status: 201
      })).data;
      const queue = async () => (await request<JobList>("/kitchen-jobs", { auth: kitchen })).data;
      const jobItem = (await queue()).items.find((item) => item.kitchenJobId === dispatch.job.id);
      if (!jobItem) throw new Error("Dispatch did not reach the queue");
      const transition = async (item: Item, status: string, auth: string, quantity?: string) =>
        (await request<Item>(`/kitchen-job-items/${item.id}/transitions`, {
          auth, body: quantity ? { version: item.version, status, quantity } : { version: item.version, status }
        })).data;
      const inProgress = await transition(jobItem, "PREPARING", kitchen);
      const ready = await transition(inProgress, "READY", kitchen, "1");
      const remainder = (await queue()).items.find((item) => item.id === jobItem.id);
      expect(ready.id).not.toBe(jobItem.id);
      expect(Number(ready.quantity)).toBe(1);
      expect(remainder?.status).toBe("PREPARING");
      expect(Number(remainder?.quantity)).toBe(1);

      const renamed = (await request<Ticket>(`/tickets/${ticket.id}`, {
        auth: waiter, method: "PATCH", body: { version: ticket.version, label: "ລະບຽງ 03" }
      })).data;
      expect(renamed.id).toBe(ticket.id);
      expect(renamed.label).toBe("ລະບຽງ 03");
      expect((await queue()).jobs.find((job) => job.id === dispatch.job.id)?.ticketLabel).toBe(renamed.label);
      expect((await queue()).items.find((item) => item.id === ready.id)?.status).toBe("READY");
      await transition(ready, "SERVED", waiter);
      if (!remainder) throw new Error("Partial completion lost the remaining portion");
      await transition(await transition(remainder, "READY", kitchen), "SERVED", waiter);
      expect((await queue()).jobs.some((job) => job.id === dispatch.job.id)).toBe(false);

      // Send a second order round after the first is complete. A retry must not
      // issue another job or revive any of the earlier portions.
      const laterLine = (await request<Versioned>(`/orders/${order.id}/items`, {
        auth: waiter, body: { variantId: variant.id, quantity: "1" }, status: 201
      })).data;
      const secondOptions = { auth: waiter, body: { stationId: station.id }, key: "kitchen-round-2", status: 201 };
      const second = (await request<{ job: Job }>(`/orders/${order.id}/kitchen-dispatches`, secondOptions)).data;
      expect((await request<{ job: Job }>(`/orders/${order.id}/kitchen-dispatches`, secondOptions)).data.job.id).toBe(second.job.id);
      expect(second.job.id).not.toBe(dispatch.job.id);
      const secondQueue = await queue();
      expect(secondQueue.jobs.some((job) => job.id === dispatch.job.id)).toBe(false);
      const secondItem = secondQueue.items.find((item) => item.kitchenJobId === second.job.id);
      if (!secondItem) throw new Error("Second round did not reach the queue");
      expect(Number(secondItem.quantity)).toBe(1);
      await transition(await transition(await transition(secondItem, "PREPARING", kitchen), "READY", kitchen), "SERVED", waiter);

      const billPath = `/orders/${order.id}/bills`;
      const billBody = { items: [{ orderItemId: line.id, quantity: "2" }, { orderItemId: laterLine.id, quantity: "1" }] };
      const denied = await request(billPath, { auth: waiter, body: billBody, key: "waiter-not-manager", status: 403 });
      expect(denied.error?.code).toBe("forbidden");
      const bill = (await request<Versioned & { total: string; currency: string }>(billPath, {
        auth: manager, body: billBody, key: "same-manager-key", status: 201
      })).data;
      expect(Number(bill.total)).toBe(105000);
      expect(bill.currency).toBe("LAK");
      const draftClose = await request(`/tickets/${ticket.id}/close`, {
        auth: manager, body: { version: renamed.version }, status: 409
      });
      expect(draftClose.error?.code).toBe("ticket_has_draft_bills");
      await request(`/bills/${bill.id}/issue`, { auth: manager, method: "POST" });
      const payPath = `/bills/${bill.id}/payments`;
      const payBody = { method: "CASH", amount: bill.total };
      const deniedPayment = await request(payPath, { auth: waiter, body: payBody, key: "waiter-payment-denied", status: 403 });
      expect(deniedPayment.error?.code).toBe("forbidden");
      // The same manager-generated key may appear in a different operation scope;
      // rereading the bill creation result must never return the payment result.
      const options = { auth: manager, body: payBody, key: "same-manager-key", status: 201 };
      const first = (await request<Versioned & { amount: string }>(payPath, options)).data;
      const retry = (await request<Versioned & { amount: string }>(payPath, options)).data;
      expect(retry.id).toBe(first.id);
      expect(Number(retry.amount)).toBe(105000);
      const billRetry = await request<Versioned & { total: string }>(billPath, {
        auth: manager, body: billBody, key: "same-manager-key", status: 201
      });
      expect(billRetry.data.id).toBe(bill.id);
      expect(billRetry.data.total).toBe(bill.total);
      const closed = await request<Ticket>(`/tickets/${ticket.id}/close`, {
        auth: manager, body: { version: renamed.version }
      });
      expect(closed.data.status).toBe("CLOSED");
      type Audit = { entityId: string; entityType: string; actorUserId: string; metadata: Record<string, unknown> };
      const { data: audit } = await request<Audit[]>("/audit-logs?limit=100", { auth: owner });
      expect(audit.filter((event) => event.entityType === "payment" && event.entityId === first.id)).toHaveLength(1);
      const rename = audit.find((event) => event.entityType === "ticket" && event.entityId === ticket.id && event.metadata.previousLabel);
      expect(rename?.actorUserId).toBeTruthy();
      expect(rename?.metadata).toMatchObject({ previousLabel: "ໂຕະສວນ 07", label: "ລະບຽງ 03" });
      await db.transaction(async (tx) => {
        await setRlsContext(tx, { organizationId, local: true });
        const [auditRow] = await tx.execute<{ id: string }>(sql`select id from audit_logs where entity_type='ticket' and entity_id=${ticket.id} limit 1`);
        expect(auditRow?.id).toBeTruthy();
        const altered = await tx.execute(sql`update audit_logs set metadata=metadata where id=${auditRow!.id} returning id`);
        const removed = await tx.execute(sql`delete from audit_logs where id=${auditRow!.id} returning id`);
        expect(altered).toHaveLength(0);
        expect(removed).toHaveLength(0);
      });
      if (process.env.SUPSON_PILOT_BROWSER === "1") {
        const browser = Bun.spawn(["node", "scripts/pilot-browser.mjs"], {
          env: { ...process.env, POS_BROWSER_ORIGIN: origin, POS_BROWSER_PASSWORD: password },
          stdout: "inherit", stderr: "inherit"
        });
        expect(await browser.exited).toBe(0);
      }
    } finally {
      await http.stop(true);
      await db.$client.end({ timeout: 2 });
    }
  }, 90_000);
}
