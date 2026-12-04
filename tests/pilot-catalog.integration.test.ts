import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db";
import type { Logger } from "../src/infra/logger";

const url = process.env.SUPSON_CATALOG_TEST_DATABASE_URL;
const adminEmail = "platform-catalog@supson-pilot.example";
const ownerEmail = "owner-catalog@supson-pilot.example";
const managerEmail = "manager-catalog@supson-pilot.example";
const password = "Supson-Catalog-fixture-only";
const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
type Versioned = { id: string; version: number };
type Vat = { mode: string; ratePercent: string | null; effectiveDate: string | null };
type VatResult = { current: Vat; businessDate: string; upcoming: Vat[] };

if (!url) test.skip("catalog HTTP tests require disposable SUPSON_CATALOG_TEST_DATABASE_URL", () => {});
else {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" || !/^\/supson_pilot_[a-z0-9]+$/u.test(parsed.pathname)) throw new Error("Catalog test requires a disposable loopback database");
  test("catalog HTTP: VAT permissions and effective date; stock setting; import preview, apply and reuse", async () => {
    const origin = "https://catalog.supson-pilot.example";
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, APP_ORIGIN: origin, PLATFORM_ADMIN_EMAIL: adminEmail, INVITATION_BASE_URL: `${origin}/invite` });
    const app = createApp({ config, logger, db: createDatabase(config) });
    let orgId = "";
    async function request<T>(path: string, { body, auth, status = 200, method }: { body?: object; auth?: string; status?: number; method?: string } = {}) {
      const headers = new Headers({ Origin: origin });
      if (orgId) headers.set("X-Organization-Id", orgId);
      if (auth) headers.set("Cookie", auth);
      if (body) headers.set("Content-Type", "application/json");
      const res = await app.request(`${origin}/api/v1${path}`, { method: method ?? (body ? "POST" : "GET"), headers, ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await res.json() as { data: T; error?: { code: string } };
      if (res.status !== status) throw new Error(`${path}: expected ${status}, got ${res.status} (${result.error?.code})`);
      return { data: result.data, code: result.error?.code, cookie: res.headers.get("Set-Cookie")?.split(";")[0] };
    }
    await request("/platform/bootstrap-admin", { body: { email: adminEmail, name: "Catalog QA", password }, status: 201 });
    const admin = (await request("/auth/login", { body: { email: adminEmail, password } })).cookie!;
    const created = (await request<{ organization: { id: string }; ownerInvitation: { url: string } }>("/platform/organizations", {
      auth: admin, body: { name: "Catalog QA", slug: "supson-catalog-qa", ownerEmail, ownerName: "Owner QA" }, status: 201
    })).data;
    orgId = created.organization.id;
    async function activate(invite: string, email: string, name: string) {
      const token = new URLSearchParams(new URL(invite).hash.slice(1)).get("token");
      await request("/auth/accept-invitation", { body: { token, email, name, password } });
      return (await request("/auth/login", { body: { email, password } })).cookie!;
    }
    const owner = await activate(created.ownerInvitation.url, ownerEmail, "Owner QA");
    const branch = (await request<Versioned>("/locations", { auth: owner, status: 201, body: { name: "Fixture", code: "fixture" } })).data;
    const role = (await request<Versioned>("/roles", { auth: owner, status: 201, body: { name: "Manager", permissionCodes: ["catalog.manage", "inventory.manage"] } })).data;
    const invitation = (await request<{ url: string }>("/staff-invitations", { auth: owner, status: 201, body: {
      displayName: "Manager QA", email: managerEmail, locationIds: [branch.id], roleIds: [role.id]
    } })).data;
    const manager = await activate(invitation.url, managerEmail, "Manager QA");

    const initialVat = (await request<VatResult>("/catalog/vat-settings", { auth: owner })).data;
    expect(initialVat.current).toEqual({ mode: "PENDING", ratePercent: null, effectiveDate: null });
    await request("/catalog/vat-settings", { auth: manager, status: 403, body: { mode: "INCLUSIVE", ratePercent: "10", effectiveDate: initialVat.businessDate } });
    await request("/catalog/vat-settings", { auth: owner, status: 400, body: { mode: "INCLUSIVE", ratePercent: "NaN", effectiveDate: initialVat.businessDate } });
    await request("/catalog/vat-settings", { auth: owner, status: 409, body: { mode: "INCLUSIVE", ratePercent: "10", effectiveDate: "2000-01-01" } });
    const future = (await request<VatResult>("/catalog/vat-settings", { auth: owner, status: 201, body: { mode: "INCLUSIVE", ratePercent: "9.5", effectiveDate: "2099-01-01" } })).data;
    expect(future.current.mode).toBe("PENDING");
    expect(future.upcoming[0]).toEqual({ mode: "INCLUSIVE", ratePercent: "9.500000", effectiveDate: "2099-01-01" });
    const effective = (await request<VatResult>("/catalog/vat-settings", { auth: owner, status: 201, body: { mode: "EXCLUSIVE", ratePercent: "10", effectiveDate: initialVat.businessDate } })).data;
    expect(effective.current.mode).toBe("EXCLUSIVE");
    expect(effective.current.ratePercent).toBe("10.000000");

    expect((await request<{ enabled: boolean }>("/catalog/stock-settings", { auth: manager })).data.enabled).toBe(false);
    const csv = [
      "Handle,SKU,Name,Category,Option 1 name,Option 1 value,Default price,Available for sale [Shop]",
      "fixture,QA-001,ກາເຟທົດສອບ,ຄາເຟ່,Temp,Hot,20000,N",
      "fixture,QA-002,,,Temp,Iced,25000,"
    ].join("\n");
    const preview = (await request<{ rows: Array<{ price: string; available: boolean }>; errors: unknown[]; previewToken: string }>(
      "/catalog/loyverse/preview", { auth: manager, body: { csv } }
    )).data;
    expect(preview.rows.map(({ price, available }) => [price, available])).toEqual([["20000", false], ["25000", false]]);
    expect(preview.errors).toEqual([]);
    const invalidChange = await request("/catalog/loyverse/import", { auth: manager, status: 409, body: { csv: csv.replace("20000", "120"), previewToken: preview.previewToken } });
    expect(invalidChange.code).toBe("import_preview_required");
    const result = (await request<{ productsCreated: number; variantsCreated: number; categoriesCreated: number }>("/catalog/loyverse/import", {
      auth: manager, status: 201, body: { csv, previewToken: preview.previewToken }
    })).data;
    expect(result).toEqual({ productsCreated: 1, variantsCreated: 2, categoriesCreated: 1 });
    await request("/catalog/loyverse/import", { auth: manager, status: 409, body: { csv, previewToken: preview.previewToken } });
    const blocksDuplicate = (await request<typeof preview>("/catalog/loyverse/preview", { auth: manager, body: { csv } })).data;
    expect(blocksDuplicate.errors.length).toBeGreaterThan(0);
    expect(blocksDuplicate.previewToken).toBeNull();
    const menu = (await request<Array<Versioned & { soldOut: boolean; modifiers: unknown[] }>>("/catalog/products", { auth: owner })).data;
    expect(menu[0]?.soldOut).toBe(true);
    const modifiers = [{ id: "a1423150-020d-43a6-80c8-fe830741e946", name: "ເພີ່ມ", price: "5000" }];
    const edited = (await request<{ soldOut: boolean; modifiers: object[] }>(`/catalog/products/${menu[0]!.id}`, {
      auth: manager, method: "PATCH", body: { version: menu[0]!.version, soldOut: false, modifiers }
    })).data;
    expect(edited.modifiers).toEqual(modifiers);
    expect(edited.soldOut).toBe(false);
    const variants = (await request<Array<Versioned & { productId: string; sku: string; name: string }>>("/catalog/variants", { auth: owner })).data;
    expect(variants.map(({ productId, sku, name }) => [productId, sku, name])).toEqual([
      [menu[0]!.id, "QA-001", "Temp: Hot"], [menu[0]!.id, "QA-002", "Temp: Iced"]
    ]);
    const prices = (await request<Array<{ variantId: string; price: string }>>("/catalog/price-list-items", { auth: owner })).data;
    expect(variants.map(({ id }) => Number(prices.find(({ variantId }) => variantId === id)?.price))).toEqual([20000, 25000]);
    const warehouse = (await request<Versioned>("/warehouses", { auth: owner, status: 201, body: { locationId: branch.id, code: "MAIN", name: "QA Warehouse" } })).data;
    const countBody = { warehouseId: warehouse.id, items: [{ variantId: variants[0]!.id, countedQuantity: "3" }] };
    expect((await request("/inventory/counts", { auth: manager, status: 409, body: countBody })).code).toBe("stock_counting_disabled");
    await request("/catalog/stock-settings", { auth: manager, method: "PATCH", body: { enabled: true } });
    expect((await request<{ enabled: boolean }>("/catalog/stock-settings", { auth: manager })).data.enabled).toBe(true);
    const count = (await request<Versioned>("/inventory/counts", { auth: manager, status: 201, body: countBody })).data;
    await request("/catalog/stock-settings", { auth: manager, method: "PATCH", body: { enabled: false } });
    expect((await request(`/inventory/counts/${count.id}/post`, { auth: manager, status: 409, body: { version: count.version } })).code).toBe("stock_counting_disabled");
    await request("/catalog/stock-settings", { auth: manager, method: "PATCH", body: { enabled: true } });
    const posted = (await request<{ status: string }>(`/inventory/counts/${count.id}/post`, { auth: manager, body: { version: count.version } })).data;
    expect(posted.status).toBe("POSTED");
  }, 20_000);
}
