import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db";
import type { Logger } from "../src/infra/logger";

const url = process.env.SUPSON_MONEY_DATABASE_URL;
const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: (...args) => { console.error(...args); } };
if (!url) {
  test.skip("finance controls require SUPSON_MONEY_DATABASE_URL and a fresh, migrated disposable DB", () => {});
} else {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" || !/^\/supson_pilot_[0-9]+$/.test(parsed.pathname)) {
    throw Error("Money integration test requires a disposable loopback PostgreSQL database");
  }
  test("finance HTTP: split atomicity, discounts, mixed refund, durable ledger and correction", async () => {
    const origin = "http://127.0.0.1";
    const platformEmail = "money-platform@supson-pilot.example";
    const ownerEmail = "money-owner@supson-pilot.example";
    const password = "Supson-money-disposable-2026!";
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, DATABASE_SSL: "false", APP_ORIGIN: origin,
      PLATFORM_ADMIN_EMAIL: platformEmail, INVITATION_BASE_URL: `${origin}/invite` });
    const db = createDatabase(config);
    const app = createApp({ config, db, logger });
    let orgId: string | undefined;
    let owner: string | undefined;
    type Row = { id: string; total: string };
    const call = async <T = Row>(path: string, body?: object, options: { expected?: number | number[]; key?: string; cookie?: string; method?: string } = {}) => {
      const headers = new Headers({ Origin: origin });
      const cookie = options.cookie ?? owner;
      if (cookie) headers.set("Cookie", cookie);
      if (orgId) headers.set("X-Organization-Id", orgId);
      if (body) headers.set("Content-Type", "application/json");
      if (options.key) headers.set("Idempotency-Key", options.key);
      const init: RequestInit = { headers, method: options.method ?? (body ? "POST" : "GET") };
      if (body) init.body = JSON.stringify(body);
      const response = await app.request(`${origin}/api/v1${path}`, init);
      const json = await response.json() as { data: T; error?: { code: string } };
      if (!(Array.isArray(options.expected) ? options.expected : [options.expected ?? 200]).includes(response.status)) throw Error(`${init.method} ${path}: ${response.status}: ${json.error?.code ?? JSON.stringify(json)}`);
      return { ...json, status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0] };
    };
    const create = async <T = Row>(path: string, body: object) => (await call<T>(path, body, { expected: 201 })).data;
    try {
      await create("/platform/bootstrap-admin", { name: "Finance QA admin", email: platformEmail, password });
      const admin = (await call("/auth/login", { email: platformEmail, password })).cookie;
      if (!admin) throw Error("No admin session");
      const { organization, ownerInvitation } = (await call<{ organization: Row; ownerInvitation: { url: string } }>("/platform/organizations",
        { name: "Finance QA", slug: "finance-qa", ownerName: "Finance QA owner", ownerEmail }, { cookie: admin, expected: 201 })).data;
      orgId = organization.id;
      const token = new URLSearchParams(new URL(ownerInvitation.url).hash.slice(1)).get("token");
      await call("/auth/accept-invitation", { email: ownerEmail, name: "Finance QA owner", password, token });
      owner = (await call("/auth/login", { email: ownerEmail, password })).cookie;
      if (!owner) throw Error("No owner session");
      const { id: locationId } = await create("/locations", { name: "Kanghan QA", code: "main" });
      const { id: categoryId } = await create("/catalog/categories", { name: "ອາຫານ", code: "menu" });
      const { id: unitId } = await create("/catalog/units", { name: "ຈານ", code: "dish", symbol: "ຈານ" });
      const { id: productId } = await create("/catalog/products", { name: "ຕົ້ມຍຳ", type: "PREPARED", categoryId });
      const { id: variantId } = await create("/catalog/variants", { name: "ຕົ້ມຍຳ", productId, unitId });
      const { id: priceListId } = await create("/catalog/price-lists", { name: "ລາຄາ", currency: "LAK", default: true });
      await create("/catalog/price-list-items", { priceListId, variantId, price: "35000" });
      const locationPath = `/locations/${locationId}`;
      const closePath = locationPath + "/day-close";
      const day = (await call<{ businessDate: string }>(closePath)).data.businessDate;
      await call(locationPath + "/cash-movements", { businessDate: day, kind: "OPENING", amount: "50000", confirmed: true }, { expected: 201, key: "opening" });
      const draft = await create<{ ticket: Row & { version: number }; order: Row }>("/tickets", { locationId, label: "ໂຕະ 20", context: "DINE_IN" });
      const orderPath = `/orders/${draft.order.id}`;
      const item = await create(orderPath + "/items", { variantId, quantity: "3", note: "ບໍ່ເຜັດ" });
      const portion = (quantity: string) => [{ orderItemId: item.id, quantity }];
      await call(orderPath + "/bills/split", { first: portion("1"), second: portion("1") }, { expected: 409, key: "incomplete" });
      const split = (await call<Row[]>(orderPath + "/bills/split", { first: portion("1"), second: portion("2") }, { expected: 201, key: "split" })).data;
      expect(split.map(({ total }) => total)).toEqual(["35000.000000", "70000.000000"]);
      const [first, second] = split;
      if (!first || !second) throw Error("Expected 2 split bills");
      for (const bill of split) await call(`/bills/${bill.id}/issue`, undefined, { method: "POST" });
      const capture = async (bill: Row, tenders: object[], key: string) => (await call<{ payments: Row[] }>(`/bills/${bill.id}/payments`, { tenders, transferConfirmed: true }, { expected: 201, key })).data;
      const racingOptions = { tenders: [{ method: "CASH", amount: "35000" }] };
      const productionApp = createApp({ config: { ...config, NODE_ENV: "production" }, db, logger });
      const pendingVat = await productionApp.request(`${origin}/api/v1/bills/${first.id}/payments`, {
        method: "POST", body: JSON.stringify(racingOptions),
        headers: { Origin: origin, Cookie: owner, "X-Organization-Id": orgId, "Content-Type": "application/json", "Idempotency-Key": "production-vat-gate" }
      });
      expect(pendingVat.status).toBe(409);
      expect(await pendingVat.json()).toMatchObject({ error: { code: "vat_pending" } });
      const race = await Promise.all([
        call(`/bills/${first.id}/payments`, racingOptions, { expected: [201, 409], key: "first-a" }),
        call(`/bills/${first.id}/payments`, racingOptions, { expected: [201, 409], key: "first-b" })
      ]);
      expect(race.map((reply) => reply.status).sort()).toEqual([201, 409]);
      const captured = await capture(second, [{ method: "CASH", amount: "20000" }, { method: "TRANSFER", amount: "50000" }], "second");
      expect((await capture(second, [{ method: "CASH", amount: "20000" }, { method: "TRANSFER", amount: "50000" }], "second")).payments).toEqual(captured.payments);
      const payId = captured.payments[0]?.id;
      await call("/refunds", { paymentId: payId, amount: "1", reason: "partial" }, { expected: 409, key: "denied-partial" });
      const refundPath = `/bills/${second.id}/refund`;
      const refunded = (await call<{ refunds: { amount: string }[] }>(refundPath, { reason: "test reversal", confirmed: true }, { expected: 201, key: "refund" })).data;
      expect(refunded.refunds.map(({ amount }) => amount).sort()).toEqual(["20000.000000", "50000.000000"]);
      await call(refundPath, { reason: "test reversal", confirmed: true }, { expected: 409, key: "other-refund" });
      const receipt = (await call<{ total: string; refunded: boolean; items: { note: string }[] }>(`/bills/${second.id}/receipt`)).data;
      expect(receipt).toMatchObject({ total: "70000.000000", refunded: true });
      expect(receipt.items[0]?.note).toBe("ບໍ່ເຜັດ");
      const details = (await call<{ bills: { id: string; settled: boolean; refunded: boolean }[] }>(`/tickets/${draft.ticket.id}`)).data;
      expect(details.bills.find((bill) => bill.id === first.id)).toMatchObject({ settled: true, refunded: false });
      expect(details.bills.find((bill) => bill.id === second.id)).toMatchObject({ settled: true, refunded: true });
      await call(`/tickets/${draft.ticket.id}/close`, { version: draft.ticket.version });
      const discounted = await create<{ ticket: Row; order: Row }>("/tickets", { locationId, context: "TAKEAWAY", label: "ກັບບ້ານ" });
      const discountItem = await create(`/orders/${discounted.order.id}/items`, { variantId, quantity: "1" });
      const discountBill = (await call<Row>(`/orders/${discounted.order.id}/bills`, {
        items: [{ orderItemId: discountItem.id, quantity: "1" }], discount: { type: "PERCENT", value: "100", reason: "courtesy" }
      }, { expected: 201, key: "complementary-bill" })).data;
      expect(discountBill.total).toBe("0.000000");
      await call(`/bills/${discountBill.id}/issue`, undefined, { method: "POST" });
      await capture(discountBill, [], "zero");
      const summary = (await call<Record<string, unknown>>(`${closePath}?businessDate=${day}`)).data;
      expect(summary).toMatchObject({ billCount: 3, refundCount: 1, expectedCash: "85000.000000", expectedTransfer: "0.000000" });
      const close = { businessDate: day, actualCash: "85000", actualTransfer: "0", confirmed: true };
      await call(closePath, close, { expected: 201, key: "close" });
      await call(closePath + "/corrections", { ...close, actualCash: "84000", reason: "Recount" }, { expected: 201, key: "close-correction" });
      const report = (await call<Record<string, unknown>>(`${locationPath}/reports?from=${day}&to=${day}`)).data;
      expect(report).toMatchObject({ netSales: "35000.000000", discountTotal: "35000.000000", profit: null });
    } finally {
      await db.$client.end({ timeout: 2 });
    }
  }, 90_000);
}
