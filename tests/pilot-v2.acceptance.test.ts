import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db";
import type { Logger } from "../src/infra/logger";
import { pilotWebAssets } from "../src/web";

const url = process.env.SUPSON_PILOT_V2_DATABASE_URL;
const password = "Supson-v2-disposable-test-only";
const domain = "supson-v2.example";
const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
type Row = { id: string; version: number };
type Ticket = Row & { label: string; businessDate: string };
type Job = Row & { stationId: string; dispatchNumber: string; ticketId: string; ticketLabel: string };
type JobItem = Row & { kitchenJobId: string; quantity: string; status: string };
type Tender = { id: string; method: string; amount: string };
type Receipt = { total: string; tenders: Tender[] };
type Closing = { billCount: number; refundCount: number; cashRefunds: string; transferRefunds: string; expectedCash: string; expectedTransfer: string; close: unknown; corrections: unknown[] };
type Payload<T> = { data: T; error?: { code: string; message?: string } };

if (!url) {
  test.skip("v2 isolated PostgreSQL pilot (run scripts/pilot-v2-acceptance.sh)", () => {});
} else {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" || parsed.username !== "pilot_runtime" || !/^\/supson_pilot_[0-9]+$/.test(parsed.pathname)) {
    throw Error("V2 test requires a disposable loopback database owned by the pilot harness.");
  }
  test("three-station Lao tickets, assignment isolation, mixed tender, durable receipt and day close", async () => {
    const serverApp = new Hono();
    const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: serverApp.fetch });
    const origin = listener.url.origin;
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, DATABASE_SSL: "false",
      APP_ORIGIN: origin, PLATFORM_ADMIN_EMAIL: `platform@${domain}`, INVITATION_BASE_URL: `${origin}/invite` });
    const db = createDatabase(config);
    serverApp.get("/pos", pilotWebAssets);
    serverApp.get("/pos/*", pilotWebAssets);
    serverApp.route("/", createApp({ config, db, logger }));
    let orgId = "";
    async function call<T>(path: string, o: { actor?: string; method?: string; body?: object; status?: number | number[]; key?: string } = {}) {
      const headers = new Headers({ Origin: origin, "Content-Type": "application/json" });
      if (orgId) headers.set("X-Organization-Id", orgId);
      if (o.actor) headers.set("Cookie", o.actor);
      if (o.key) headers.set("Idempotency-Key", o.key);
      const method = o.method ?? (o.body ? "POST" : "GET");
      const init: RequestInit = { method, headers };
      if (o.body) init.body = JSON.stringify(o.body);
      const reply = await fetch(`${origin}/api/v1${path}`, init);
      const body = await reply.json() as Payload<T>;
      const allowed = [o.status ?? 200].flat();
      if (!allowed.includes(reply.status)) throw Error(`${method} ${path}: expected ${allowed.join("/")}; got ${reply.status} ${body.error?.code ?? ""} ${body.error?.message ?? ""}`);
      return { ...body, cookie: reply.headers.get("Set-Cookie")?.split(";")[0] };
    }
    const login = async (email: string) => {
      const session = (await call("/auth/login", { body: { email, password } })).cookie;
      if (!session) throw Error("No test session was created.");
      return session;
    };
    const accept = async (link: string, email: string, name: string) => {
      const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
      if (!token) throw Error("Missing test invitation token.");
      await call("/auth/accept-invitation", { body: { token, email, name, password } });
      return login(email);
    };
    try {
      expect((await fetch(`${origin}/pos/`)).status).toBe(200);
      await call("/ready");
      await call("/platform/bootstrap-admin", { status: 201, body: { email: `platform@${domain}`, name: "Platform test", password } });
      const admin = await login(`platform@${domain}`);
      const { organization, ownerInvitation } = (await call<{ organization: Row; ownerInvitation: { url: string } }>("/platform/organizations", {
        actor: admin, status: 201, body: { name: "Supson V2 Fixture", slug: "supson-v2-fixture", ownerEmail: `owner@${domain}`, ownerName: "Owner" }
      })).data;
      orgId = organization.id;
      const owner = await accept(ownerInvitation.url, `owner@${domain}`, "Owner");
      const create = async <T = Row>(path: string, body: object, actor = owner) => (await call<T>(path, { body, actor, status: 201 })).data;
      const location = await create("/locations", { name: "Fixture branch", code: "main" });
      const waiterRole = await create("/roles", { name: "Waiter", permissionCodes: ["catalog.view", "tickets.create", "tickets.view", "tickets.update", "kitchen.view", "kitchen.dispatch", "kitchen.serve"] });
      const kitchenRole = await create("/roles", { name: "Kitchen", permissionCodes: ["kitchen.view", "kitchen.update"] });
      const managerRole = await create("/roles", { name: "Manager", permissionCodes: ["catalog.manage", "tickets.view", "tickets.close", "payments.create", "refunds.create"] });
      async function staff(name: string, roleIds: string[]) {
        const email = `${name}@${domain}`;
        const { url: invite } = await create<{ url: string }>("/staff-invitations", {
          displayName: name, email, locationIds: [location.id], roleIds
        });
        return accept(invite, email, name);
      }
      const waiterA = await staff("wa", [waiterRole.id]);
      const waiterB = await staff("wb", [waiterRole.id]);
      const kitchen = await staff("kitchen", [kitchenRole.id, waiterRole.id]);
      const cafe = await staff("cafe", [kitchenRole.id]);
      const manager = await staff("manager", [managerRole.id]);
      const spareManager = await staff("spare-manager", [managerRole.id]);
      await call("/staff-invitations", { actor: manager, body: { displayName: "not-provisioned", email: `denied@${domain}`, locationIds: [location.id], roleIds: [waiterRole.id] }, status: 403 });
      const main = await create("/kitchen-stations", { locationId: location.id, name: "ຄົວ", code: "hot" });
      const drinks = await create("/kitchen-stations", { locationId: location.id, name: "ບານ້ຳ", code: "bar" });
      const coffee = await create("/kitchen-stations", { locationId: location.id, name: "ຄາເຟ່", code: "cafe" });
      const employees = (await call<Array<Row & { displayName: string }>>("/employees", { actor: owner })).data;
      for (const [name, stationIds] of [["kitchen", [main.id, drinks.id]], ["cafe", [coffee.id]]] as const) {
        const employee = employees.find((it) => it.displayName === name);
        if (!employee) throw Error(`Fixture employee lookup failed: ${name}`);
        await call(`/employees/${employee.id}/kitchen-stations`, { method: "PUT", actor: owner, body: { stationIds } });
      }
      const managerEmployee = employees.find((it) => it.displayName === "manager");
      const kitchenEmployee = employees.find((it) => it.displayName === "kitchen");
      const spareEmployee = employees.find((it) => it.displayName === "spare-manager");
      if (!managerEmployee || !kitchenEmployee || !spareEmployee) throw Error("Missing receipt printer fixture staff");
      const printerPath = `/locations/${location.id}/receipt-printer`;
      const getPrinter = async (actor: string) => (await call<{
        configured: boolean; canPrint: boolean; employeeId: string | null
      }>(printerPath, { actor })).data;
      const setPrinter = (actor: string, employeeId: string | null, status = 200) =>
        call(printerPath, { method: "PUT", actor, body: { employeeId }, status });
      expect(await getPrinter(manager)).toEqual({ configured: false, canPrint: false, employeeId: null });
      await setPrinter(manager, managerEmployee.id, 403);
      await setPrinter(owner, kitchenEmployee.id, 400);
      await setPrinter(owner, spareEmployee.id);
      expect((await getPrinter(spareManager)).canPrint).toBe(true);
      await call(`/employees/${spareEmployee.id}/assignments`, { method: "PATCH", actor: owner, body: { roleIds: [waiterRole.id] } });
      await call(printerPath, { actor: spareManager, status: 403 });
      await call(`/employees/${spareEmployee.id}/assignments`, { method: "PATCH", actor: owner, body: { roleIds: [managerRole.id] } });
      expect(await getPrinter(spareManager)).toEqual({ configured: false, canPrint: false, employeeId: null });
      await setPrinter(owner, managerEmployee.id);
      expect(await getPrinter(manager)).toEqual({ configured: true, canPrint: true, employeeId: null });
      expect(await getPrinter(spareManager)).toEqual({ configured: true, canPrint: false, employeeId: null });
      expect(await getPrinter(owner)).toEqual({ configured: true, canPrint: false, employeeId: managerEmployee.id });
      await call(printerPath, { actor: waiterA, status: 403 });
      await call(`/locations/${(await create("/locations", { name: "Unassigned fixture branch", code: "other" })).id}/receipt-printer`,
        { actor: manager, status: 403 });
      const unit = await create("/catalog/units", { code: "item", name: "ຈານ", symbol: "ຈານ" }, manager);
      const priceList = await create("/catalog/price-lists", { name: "Fixture LAK", currency: "LAK", default: true }, manager);
      const setRoute = (categoryId: string, stationId: string) => call("/kitchen-routing", {
        method: "PUT", actor: owner, body: { locationId: location.id, categoryId, stationId }, status: [200, 201]
      });
      async function product(name: string, price: string, stationId?: string) {
        const category = await create("/catalog/categories", { name: `Fixture ${name}` }, manager);
        const p = await create("/catalog/products", { name, categoryId: category.id, type: "PREPARED", taxable: false }, manager);
        const variant = await create("/catalog/variants", { name, productId: p.id, unitId: unit.id }, manager);
        await create("/catalog/price-list-items", { priceListId: priceList.id, variantId: variant.id, price }, manager);
        if (stationId) await setRoute(category.id, stationId);
        return { ...variant, categoryId: category.id };
      }
      const soup = await product("ຕົ້ມຍຳກຸ້ງ", "115000", main.id);
      const icedCoffee = await product("ອາເມລິກາໂນ້", "40000");
      const beer = await product("ເບຍລາວປ໋ອງໃຫຍ່", "25000", drinks.id);
      const { ticket, order } = await create<{ ticket: Ticket; order: Row }>("/tickets", {
        locationId: location.id, context: "DINE_IN", label: "ໂຕະ 07"
      }, waiterA);
      const add = (variantId: string, quantity: string, actor: string, note?: string) =>
        create(`/orders/${order.id}/items`, { variantId, quantity, ...(note ? { note } : {}) }, actor);
      const soupLine = await add(soup.id, "2", waiterA, "ນ້ຳໃສ");
      const cafeLine = await add(icedCoffee.id, "1", waiterA, "ເຢັນ");
      const dispatch = async (actor: string, key: string) => (await call<{ dispatches: { job: Job }[] }>(`/orders/${order.id}/kitchen-dispatches`, {
        actor, key, body: {}, status: 201
      })).data.dispatches.map(({ job }) => job);
      const missingRoute = await call(`/orders/${order.id}/kitchen-dispatches`, {
        actor: waiterA, key: "fixture-dispatch-1", body: {}, status: 409
      });
      expect(missingRoute.error?.code).toBe("category_station_unmapped");
      expect((await call<{ jobs: Job[] }>("/kitchen-jobs", { actor: cafe })).data.jobs).toHaveLength(0);
      await setRoute(icedCoffee.categoryId, coffee.id);
      const first = await dispatch(waiterA, "fixture-dispatch-1");
      expect(first.map((job) => job.stationId).sort()).toEqual([main.id, coffee.id].sort());
      expect(first.map((job) => job.dispatchNumber)).toEqual(["K-0001", "K-0001"]);
      const kitchenJob = first.find(({ stationId }) => stationId === main.id);
      if (!kitchenJob) throw Error("Fixture produced no soup job.");
      const queue = async (actor: string) => (await call<{ jobs: Job[]; items: JobItem[] }>("/kitchen-jobs", { actor })).data;
      const portion = (await queue(cafe)).items.find((i) => i.kitchenJobId === kitchenJob.id);
      if (!portion) throw Error("Café must see the main kitchen portion.");
      const state = async (item: JobItem, status: string, actor: string, expected = 200, quantity?: string) =>
        (await call<JobItem>(`/kitchen-job-items/${item.id}/transitions`, { actor, status: expected,
          body: { version: item.version, status, ...(quantity ? { quantity } : {}) } })).data;
      await state(portion, "PREPARING", cafe, 403);
      const running = await state(portion, "PREPARING", kitchen);
      const ready = await state(running, "READY", kitchen, 200, "1");
      expect(Number(ready.quantity)).toBe(1);
      const barLine = await add(beer.id, "1", waiterB);
      const second = await dispatch(waiterB, "fixture-dispatch-2");
      expect(second.map(({ stationId, dispatchNumber }) => ({ stationId, dispatchNumber }))).toEqual([{ stationId: drinks.id, dispatchNumber: "K-0002" }]);
      expect((await dispatch(waiterB, "fixture-dispatch-2")).map(({ id }) => id)).toEqual(second.map(({ id }) => id));
      const renamed = (await call<Ticket>(`/tickets/${ticket.id}`, { actor: waiterB, method: "PATCH", body: { version: ticket.version, label: "ໂຕະ 12" } })).data;
      const after = await queue(cafe);
      expect(renamed.id).toBe(ticket.id);
      expect(after.jobs.find(({ id }) => id === kitchenJob.id)?.ticketLabel).toBe("ໂຕະ 12");
      expect(after.items.find(({ id }) => id === ready.id)?.status).toBe("READY");
      expect(after.items.find(({ id }) => id === running.id)?.status).toBe("PREPARING");
      const bill = (await call<Row & { total: string }>(`/orders/${order.id}/bills`, {
        actor: manager, key: "fixture-bill", status: 201,
        body: { items: [{ orderItemId: soupLine.id, quantity: "2" }, { orderItemId: cafeLine.id, quantity: "1" }, { orderItemId: barLine.id, quantity: "1" }] }
      })).data;
      expect(Number(bill.total)).toBe(295000);
      await call(`/bills/${bill.id}/issue`, { actor: manager, method: "POST" });
      const payPath = `/bills/${bill.id}/payments`;
      const tenders = [{ method: "CASH", amount: "100000" }, { method: "TRANSFER", amount: "195000" }];
      await call(payPath, { actor: waiterA, key: "fixture-denied", status: 403, body: { tenders, transferConfirmed: true } });
      await call(payPath, { actor: manager, key: "fixture-transfer-unconfirmed", status: [400, 409, 422], body: { tenders } });
      await call(payPath, { actor: manager, key: "fixture-wrong-total", status: [400, 409, 422], body: { tenders: [{ method: "CASH", amount: "1" }, tenders[1]!], transferConfirmed: true } });
      const opts = { actor: manager, key: "fixture-payment", status: 201, body: { tenders, transferConfirmed: true } };
      const paid = (await call<{ payments: Tender[] }>(payPath, opts)).data;
      const retry = (await call<{ payments: Tender[] }>(payPath, opts)).data;
      expect(retry.payments.map(({ id }) => id)).toEqual(paid.payments.map(({ id }) => id));
      expect(paid.payments).toHaveLength(2);
      const freshManager = await login(`manager@${domain}`);
      const receipt = (await call<Receipt>(`/bills/${bill.id}/receipt`, { actor: freshManager })).data;
      expect(Number(receipt.total)).toBe(295000);
      expect(receipt.tenders.map(({ method, amount }) => [method, Number(amount)]).sort()).toEqual([["CASH", 100000], ["TRANSFER", 195000]]);
      for (const entry of after.items.filter(({ kitchenJobId }) => after.jobs.some(({ id, ticketId }) => id === kitchenJobId && ticketId === ticket.id))) {
        const assigned = after.jobs.find(({ id }) => id === entry.kitchenJobId)?.stationId === coffee.id ? cafe : kitchen;
        let progress = entry;
        if (progress.status === "QUEUED") progress = await state(progress, "PREPARING", assigned);
        if (progress.status === "PREPARING") progress = await state(progress, "READY", assigned);
        if (progress.status === "READY") await state(progress, "SERVED", waiterA);
      }
      await call(`/tickets/${ticket.id}/close`, { actor: manager, body: { version: renamed.version } });
      const day = ticket.businessDate;
      const locationPath = `/locations/${location.id}`;
      for (const [kind, amount, reason] of [["OPENING", "50000", "Opening float"], ["IN", "20000", "Drawer top-up"], ["OUT", "10000", "Supplies"]] as const) {
        await call(`${locationPath}/cash-movements`, { actor: manager, key: `fixture-cash-${kind}`, status: 201,
          body: { businessDate: day, kind, amount, reason, confirmed: true } });
      }
      const closePath = `${locationPath}/day-close`;
      const summary = async () => (await call<Closing>(`${closePath}?businessDate=${day}`, { actor: manager })).data;
      const prior = await summary();
      expect(prior.billCount).toBe(1);
      expect(Number(prior.expectedCash)).toBe(160000);
      expect(Number(prior.expectedTransfer)).toBe(195000);
      const closeBody = { businessDate: day, actualCash: "159000", actualTransfer: "195000", reason: "Counted shortage", confirmed: true };
      await call(closePath, { actor: manager, key: "fixture-close", status: 201, body: closeBody });
      await call(closePath, { actor: manager, key: "fixture-close-duplicate", status: 409, body: closeBody });
      const original = (await summary()).close;
      expect(original).toBeTruthy();
      await call(`${closePath}/corrections`, { actor: owner, key: "fixture-correction", status: 201,
        body: { ...closeBody, actualCash: "160000", reason: "Owner recounted the drawer" } });
      const corrected = await summary();
      expect(corrected.close).toEqual(original);
      expect(corrected.corrections).toHaveLength(1);

      const reportPath = `/reports/operations?locationId=${location.id}&from=${day}&to=${day}`;
      const report = (await call<{ daily: { billCount: number; salesTotal: string }[]; tenders: { method: string; received: string }[]; kitchen: { stationName: string; completedPortions: string }[]; profit?: unknown }>(reportPath, { actor: manager })).data;
      expect(report.daily.map(({ billCount, salesTotal }) => [billCount, Number(salesTotal)])).toEqual([[1, 295000]]);
      expect(report.tenders.map(({ method, received }) => [method, Number(received)]).sort()).toEqual([["CASH", 100000], ["TRANSFER", 195000]]);
      expect(report.kitchen.find(({ stationName }) => stationName === "ຄົວ")?.completedPortions).toMatch(/^2(?:\.0+)?$/);
      expect(report.profit).toBeUndefined();
      expect((await call<{ profit: { available: boolean } }>(reportPath, { actor: owner })).data.profit.available).toBe(false);

      // Use a second branch to keep the first close fixture and report totals unchanged.
      const secondLocation = await create("/locations", { name: "Refund fixture branch", code: "refund-lab" });
      await call(`/employees/${managerEmployee.id}/assignments`, {
        actor: owner, method: "PATCH", body: { locationIds: [location.id, secondLocation.id] }
      });
      const scenario = await create<{ ticket: Ticket; order: Row }>("/tickets", {
        locationId: secondLocation.id, context: "TAKEAWAY", label: "ກັບບ້ານ 01"
      });
      await call(`/tickets/${scenario.ticket.id}`, { actor: waiterA, status: [403, 404] });
      const item = await create(`/orders/${scenario.order.id}/items`, { variantId: soup.id, quantity: "2" });
      const allocation = { orderItemId: item.id, quantity: "1" };
      const splitPath = `/orders/${scenario.order.id}/bills/split`;
      const splitOpts = { actor: manager, key: "fixture-split", status: 201, body: { first: [allocation], second: [allocation] } };
      const split = (await call<Array<Row & { total: string }>>(splitPath, splitOpts)).data;
      expect(split.map(({ total }) => Number(total))).toEqual([115000, 115000]);
      expect(new Set(split.map(({ id }) => id)).size).toBe(2);
      expect((await call<Array<Row>>(splitPath, splitOpts)).data.map(({ id }) => id)).toEqual(split.map(({ id }) => id));
      const [firstBill, unpaidBill] = split;
      if (!firstBill || !unpaidBill) throw Error("Bill split did not produce two bills.");
      await call(`/bills/${firstBill.id}/issue`, { actor: manager, method: "POST" });
      const secondTender = { tenders: [{ method: "CASH", amount: "50000" }, { method: "TRANSFER", amount: "65000" }], transferConfirmed: true };
      const secondPaid = (await call<{ payments: Tender[] }>(`/bills/${firstBill.id}/payments`, { actor: manager, key: "fixture-split-pay", status: 201, body: secondTender })).data;
      await call(`/bills/${unpaidBill.id}/receipt`, { actor: manager, status: 404 });
      const refundPath = `/bills/${firstBill.id}/refund`;
      const refundBody = { reason: "Synthetic cancellation", confirmed: true };
      await call(refundPath, { actor: waiterA, key: "fixture-refund-denied", status: 403, body: refundBody });
      await call(refundPath, { actor: manager, key: "fixture-unconfirmed-refund", status: [400, 422], body: { ...refundBody, confirmed: false } });
      await call("/refunds", { actor: manager, key: "fixture-partial-refund", status: 409,
        body: { paymentId: secondPaid.payments[0]!.id, amount: "1", reason: "No partial refund" } });
      const refundOpts = { actor: manager, key: "fixture-full-refund", status: 201, body: refundBody };
      const refunded = (await call<{ refunds: { id: string; amount: string }[] }>(refundPath, refundOpts)).data;
      expect(refunded.refunds.map(({ amount }) => Number(amount)).sort((a, b) => a - b)).toEqual([50000, 65000]);
      expect((await call<{ refunds: { id: string }[] }>(refundPath, refundOpts)).data.refunds.map(({ id }) => id)).toEqual(refunded.refunds.map(({ id }) => id));
      await call(refundPath, { ...refundOpts, key: "fixture-already-refunded", status: 409 });
      const secondSummary = (await call<Closing>(`/locations/${secondLocation.id}/day-close?businessDate=${scenario.ticket.businessDate}`, { actor: manager })).data;
      expect([secondSummary.billCount, secondSummary.refundCount, Number(secondSummary.cashRefunds), Number(secondSummary.transferRefunds)]).toEqual([1, 1, 50000, 65000]);
      expect((await call<Receipt & { refunded: boolean }>(`/bills/${firstBill.id}/receipt`, { actor: manager })).data.refunded).toBe(true);
      if (process.env.SUPSON_PILOT_V2_BROWSER === "1") {
        const browserLocation = await create("/locations", { name: "Browser finance branch", code: "browser-fin" });
        await call(`/employees/${managerEmployee.id}/assignments`, {
          actor: owner, method: "PATCH", body: { locationIds: [location.id, secondLocation.id, browserLocation.id] }
        });
        const browserCase = await create<{ order: Row }>("/tickets", {
          locationId: browserLocation.id, context: "TAKEAWAY", label: "ກັບບ້ານ QA 03"
        });
        await create(`/orders/${browserCase.order.id}/items`, { variantId: soup.id, quantity: "2" });
        const browser = Bun.spawn(["node", "scripts/pilot-v2-browser.mjs"], {
          env: { ...process.env, POS_BROWSER_ORIGIN: origin, POS_BROWSER_PASSWORD: password, SUPSON_V2_BRANCH_ID: browserLocation.id },
          stdout: "inherit", stderr: "inherit"
        });
        expect(await browser.exited).toBe(0);
      }
    } finally {
      await listener.stop(true);
      await db.$client.end({ timeout: 2 });
    }
  }, 90_000);
}
