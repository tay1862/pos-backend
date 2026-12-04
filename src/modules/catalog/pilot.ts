import { and, asc, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import type { Database } from "../../db";
import { catalogCategories, organizations, priceLists, priceListItems, products, productVariants, units } from "../../db/schema";
import { businessDateForTimezone } from "../../domain/business-date";
import type { AppBindings, AppDependencies } from "../../http/context";
import { parseJsonBody } from "../../http/validation";
import { createOpaqueToken, sha256Hex } from "../../infra/crypto";
import { AppError } from "../../infra/errors";
import { writeAudit } from "../audit/service";
import { requireOrganizationAccess, type OrganizationAccess } from "../platform/access";
import { decimalToMicros, microsToDecimal } from "../sales/decimal";
import { catalogIdentity, MAX_CSV_LENGTH, parseLoyverseCsv } from "./loyverse";

const vatMode = z.enum(["PENDING", "NOT_REGISTERED", "INCLUSIVE", "EXCLUSIVE"]);
type VatMode = z.infer<typeof vatMode>;

export function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && !value.startsWith("0000");
}

const ratePercentPattern = /^\d{1,3}(?:\.\d{1,4})?$/u;
const vatInput = z.object({
  mode: vatMode,
  ratePercent: z.string().regex(ratePercentPattern).optional(),
  effectiveDate: z.string().refine(validCalendarDate)
}).strict().superRefine((input, ctx) => {
  const applied = input.mode === "INCLUSIVE" || input.mode === "EXCLUSIVE";
  if (applied && (!input.ratePercent || !ratePercentPattern.test(input.ratePercent) || decimalToMicros(input.ratePercent) <= 0n || decimalToMicros(input.ratePercent) > 100_000_000n)) {
    ctx.addIssue({ code: "custom", path: ["ratePercent"], message: "Specify an explicit rate greater than zero and at most 100." });
  }
  if (!applied && input.ratePercent !== undefined) {
    ctx.addIssue({ code: "custom", path: ["ratePercent"], message: "Do not specify a rate for this status." });
  }
});

export type VatPolicy = { mode: VatMode; rate: string | null; effectiveDate: string | null };
const pending: VatPolicy = { mode: "PENDING", rate: null, effectiveDate: null };

export async function resolveVatPolicy(db: Pick<Database, "execute">, organizationId: string, businessDate: string): Promise<VatPolicy> {
  const rows = await db.execute<VatPolicy>(sql`
    select "mode", "rate"::text as "rate", "effective_date"::text as "effectiveDate"
    from "pilot_vat_settings"
    where "organization_id" = ${organizationId}::uuid and "effective_date" <= ${businessDate}::date
    order by "effective_date" desc, "created_at" desc, "id" desc
    limit 1
  `);
  return rows[0] ?? pending;
}

export function vatFractionFromPercent(percent: string) {
  return microsToDecimal(decimalToMicros(percent) / 100n);
}

function displayVat(policy: VatPolicy) {
  return { mode: policy.mode, ratePercent: policy.rate === null ? null : microsToDecimal(decimalToMicros(policy.rate) * 100n), effectiveDate: policy.effectiveDate };
}

async function clockDate(db: Database, organizationId: string) {
  const [org] = await db.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  if (!org) throw new AppError("organization_not_found", "Organization was not found", 404);
  return businessDateForTimezone(org.timezone);
}

async function readVat(db: Database, organizationId: string, businessDate: string) {
  const current = await resolveVatPolicy(db, organizationId, businessDate);
  const future = await db.execute<VatPolicy>(sql`
    select distinct on ("effective_date") "mode", "rate"::text as "rate", "effective_date"::text as "effectiveDate"
    from "pilot_vat_settings"
    where "organization_id" = ${organizationId}::uuid and "effective_date" > ${businessDate}::date
    order by "effective_date" asc, "created_at" desc, "id" desc
    limit 100
  `);
  return { businessDate, current: displayVat(current), upcoming: future.map(displayVat) };
}

async function owner(c: Context<AppBindings>, db: Database) {
  const access = await requireOrganizationAccess(c, db);
  if (!access.isOwner) throw new AppError("forbidden", "Only the owner can configure VAT", 403);
  return access;
}

export async function getVatSettings(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const { organizationId } = await owner(c, db);
  return c.json({ data: await readVat(db, organizationId, await clockDate(db, organizationId)) });
}

export async function saveVatSettings(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps), access = await owner(c, db);
  const body = await parseJsonBody(c, vatInput);
  const businessDate = await clockDate(db, access.organizationId);
  if (body.effectiveDate < businessDate) throw new AppError("vat_backdate_forbidden", "VAT settings cannot be backdated", 409);
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pilot-vat:${access.organizationId}`}, 0))`);
  const rate = body.ratePercent ? vatFractionFromPercent(body.ratePercent) : null;
  const [rule] = await db.execute<{ id: string }>(sql`
    insert into "pilot_vat_settings" ("organization_id","effective_date","mode","rate","created_at")
    values (${access.organizationId}::uuid,${body.effectiveDate}::date,${body.mode},${rate}::numeric,clock_timestamp())
    returning "id"
  `);
  await audit(c, db, access, "pilot_vat_settings", rule?.id, { mode: body.mode, rate, effectiveDate: body.effectiveDate });
  return c.json({ data: await readVat(db, access.organizationId, businessDate) }, 201);
}

export async function getStockSettings(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps), { organizationId } = await requireOrganizationAccess(c, db, "catalog.manage");
  const [row] = await db.select({ enabled: organizations.stockTrackingEnabled }).from(organizations).where(eq(organizations.id, organizationId));
  return c.json({ data: row });
}

export async function saveStockSettings(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps), access = await requireOrganizationAccess(c, db, "catalog.manage");
  const { enabled } = await parseJsonBody(c, z.object({ enabled: z.boolean() }).strict());
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pilot-stock-count:${access.organizationId}`}, 0))`);
  await db.update(organizations).set({
    stockTrackingEnabled: enabled,
    version: sql`${organizations.version} + 1`,
    updatedAt: new Date()
  }).where(eq(organizations.id, access.organizationId));
  await audit(c, db, access, "pilot_stock_settings", access.organizationId, { enabled });
  return c.json({ data: { enabled } });
}

const previewInput = z.object({ csv: z.string().min(1).max(MAX_CSV_LENGTH) }).strict();
const importInput = previewInput.extend({ previewToken: z.string().regex(/^[a-f0-9]{64}$/u) });

async function importReview(db: Database, organizationId: string, csv: string) {
  const review = parseLoyverseCsv(csv);
  if (review.errors.length > 0) return review;
  const existingProducts = await db.select({ name: products.name }).from(products).where(eq(products.organizationId, organizationId));
  const existingVariants = await db.select({ sku: productVariants.sku, barcode: productVariants.barcode }).from(productVariants).where(eq(productVariants.organizationId, organizationId));
  const knownNames = new Set(existingProducts.map((product) => catalogIdentity(product.name)));
  const knownSkus = new Set(existingVariants.flatMap((variant) => variant.sku ? [catalogIdentity(variant.sku)] : []));
  const knownBarcodes = new Set(existingVariants.flatMap((variant) => variant.barcode ? [catalogIdentity(variant.barcode)] : []));
  for (const row of review.rows) {
    if (knownNames.has(catalogIdentity(row.name))) review.errors.push({ row: row.row, message: "A menu item with this name already exists. This import will not overwrite it." });
    if (knownSkus.has(catalogIdentity(row.sku))) review.errors.push({ row: row.row, message: "SKU already exists." });
    if (row.barcode && knownBarcodes.has(catalogIdentity(row.barcode))) review.errors.push({ row: row.row, message: "Barcode already exists." });
  }
  return review;
}

export async function previewLoyverseImport(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps), access = await requireOrganizationAccess(c, db, "catalog.manage");
  const { csv } = await parseJsonBody(c, previewInput);
  const review = await importReview(db, access.organizationId, csv);
  let previewToken: string | null = null;
  if (!review.errors.length) {
    previewToken = createOpaqueToken();
    const [tokenHash, csvHash] = await Promise.all([sha256Hex(previewToken), sha256Hex(csv)]);
    await db.execute(sql`
      insert into "pilot_catalog_previews" ("organization_id","actor_user_id","token_hash","csv_hash","expires_at")
      values (${access.organizationId}::uuid,${access.actor.userId}::uuid,${tokenHash},${csvHash},clock_timestamp() + interval '20 minutes')
      on conflict ("organization_id","actor_user_id") do update set
        "token_hash" = excluded."token_hash", "csv_hash" = excluded."csv_hash", "expires_at" = excluded."expires_at"
    `);
  }
  return c.json({ data: { ...review, previewToken } });
}

export async function applyLoyverseImport(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps), access = await requireOrganizationAccess(c, db, "catalog.manage");
  const { csv, previewToken } = await parseJsonBody(c, importInput);
  const org = access.organizationId;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pilot-catalog:${org}`}, 0))`);
  const [tokenHash, csvHash] = await Promise.all([sha256Hex(previewToken), sha256Hex(csv)]);
  const validated = await db.execute(sql`
    delete from "pilot_catalog_previews"
    where "organization_id" = ${org}::uuid and "actor_user_id" = ${access.actor.userId}::uuid
      and "token_hash" = ${tokenHash} and "csv_hash" = ${csvHash} and "expires_at" > clock_timestamp()
    returning "token_hash"
  `);
  if (!validated.length) throw new AppError("import_preview_required", "Preview this exact CSV before importing", 409);
  const review = await importReview(db, org, csv);
  if (review.errors.length) throw new AppError("import_conflict", "Catalog changed or the CSV contains errors", 409, review.errors);
  const existingCategories = await db.select().from(catalogCategories).where(eq(catalogCategories.organizationId, org)).orderBy(asc(catalogCategories.name));
  const categoryIds = new Map(existingCategories.map((category) => [catalogIdentity(category.name), category.id]));
  const productIds = new Map<string, string>();
  const [orgRow] = await db.select({ currency: organizations.baseCurrency }).from(organizations).where(eq(organizations.id, org));
  if (!orgRow || orgRow.currency !== "LAK") throw new AppError("currency_mismatch", "This pilot importer accepts LAK prices only", 409);
  const [preparedUnit] = await db.select().from(units).where(and(eq(units.organizationId, org), eq(units.code, "EACH")));
  if (preparedUnit && !preparedUnit.active) throw new AppError("unit_unavailable", "Re-enable the EACH unit before importing", 409);
  const unit = preparedUnit ?? (await db.insert(units).values({ organizationId: org, code: "EACH", name: "ຈານ / ອັນ", symbol: "ea" }).returning())[0]!;
  const defaultLists = await db.select().from(priceLists).where(and(eq(priceLists.organizationId, org), eq(priceLists.default, true), eq(priceLists.active, true))).limit(2);
  if (defaultLists.length > 1) throw new AppError("multiple_default_price_lists", "Select one active default price list before importing", 409);
  const priceList = defaultLists[0] ?? (await db.insert(priceLists).values({ organizationId: org, name: "Supson LAK", currency: "LAK", default: true }).returning())[0]!;
  let categoriesCreated = 0;
  for (const row of review.rows) {
    const categoryKey = catalogIdentity(row.category);
    let categoryId = categoryIds.get(categoryKey);
    if (categoryKey && !categoryId) {
      const [category] = await db.insert(catalogCategories).values({ organizationId: org, name: row.category }).returning();
      categoryId = category!.id;
      categoryIds.set(categoryKey, categoryId);
      categoriesCreated++;
    }
    const group = row.handle ? `handle:${catalogIdentity(row.handle)}` : `row:${row.row}`;
    let productId = productIds.get(group);
    if (!productId) {
      const [product] = await db.insert(products).values({
        organizationId: org, name: row.name, categoryId, description: row.description || undefined,
        soldOut: !row.available, type: "PREPARED"
      }).returning();
      productId = product!.id;
      productIds.set(group, productId);
    }
    const [variant] = await db.insert(productVariants).values({
      organizationId: org, productId, unitId: unit.id, name: row.optionLabel || row.name,
      sku: row.sku, barcode: row.barcode || undefined
    }).returning();
    await db.insert(priceListItems).values({ organizationId: org, priceListId: priceList.id, variantId: variant!.id, price: row.price });
  }
  const data = { productsCreated: productIds.size, variantsCreated: review.rows.length, categoriesCreated };
  await audit(c, db, access, "pilot_loyverse_import", undefined, data);
  return c.json({ data }, 201);
}

function requireDb(deps: AppDependencies) {
  if (!deps.db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  return deps.db;
}

function audit(c: Context<AppBindings>, db: Database, access: OrganizationAccess, entityType: string, entityId: string | undefined, metadata: Record<string, unknown>) {
  return writeAudit(db, {
    organizationId: access.organizationId, actorUserId: access.actor.userId,
    requestId: c.get("requestId"), action: "UPDATE", entityType, entityId, metadata
  });
}
