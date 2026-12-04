import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import type { Database } from "../../db";
import { locations, organizations, tickets } from "../../db/schema";
import { businessDateForTimezone } from "../../domain/business-date";
import type { AppBindings, AppDependencies } from "../../http/context";
import { parseJsonBody } from "../../http/validation";
import { AppError } from "../../infra/errors";
import { writeAudit } from "../audit/service";
import { requireLocationAccess, requireOrganizationAccess } from "../platform/access";
import { addDecimals, compareDecimals, subtractDecimal } from "../sales/decimal";
import { completeIdempotency, readIdempotency, reserveIdempotency } from "../sales/service";
import { appendRegisterEntry, getRegisterEntries, lockRegister, writableRegisterDay, type RegisterEntry, type RegisterScope } from "./register";

const dateSchema = z.string().date();
const amountSchema = z.string().regex(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/);
const reasonSchema = z.string().trim().min(1).max(500);
const cashMovementSchema = z.object({
  businessDate: dateSchema,
  kind: z.enum(["OPENING", "IN", "OUT"]),
  amount: amountSchema,
  reason: reasonSchema.optional(),
  confirmed: z.literal(true)
}).strict();
const closeSchema = z.object({
  businessDate: dateSchema,
  actualCash: amountSchema,
  actualTransfer: z.string().regex(/^(-?)(0|[1-9]\d{0,13})(\.\d{1,6})?$/),
  reason: reasonSchema.optional(),
  confirmed: z.literal(true)
}).strict();

type DbReader = Pick<Database, "select" | "execute">;
type TenderLine = { method: string; amount: string };
const isTender = (value: unknown): value is TenderLine => {
  if (typeof value !== "object" || value === null || !("method" in value) || !("amount" in value)) return false;
  return typeof value.method === "string" && amountSchema.safeParse(value.amount).success;
};

export const summarize = (entries: RegisterEntry[]) => {
  const sumAmount = (kind: RegisterEntry["kind"]) => addDecimals(entries.filter((row) => row.kind === kind).map((row) => row.amount ?? "0"));
  const sumTender = (kind: "PAYMENT" | "REFUND", methods: readonly string[]) => addDecimals(entries
    .filter((row) => row.kind === kind)
    .flatMap((row) => Array.isArray(row.payload.tenders) ? row.payload.tenders : [])
    .filter(isTender).filter((line) => methods.includes(line.method)).map((line) => line.amount));
  const cashSales = sumTender("PAYMENT", ["CASH"]);
  const transferSales = sumTender("PAYMENT", ["TRANSFER"]);
  const cashRefunds = sumTender("REFUND", ["CASH"]);
  const transferRefunds = sumTender("REFUND", ["TRANSFER"]);
  const openingCash = sumAmount("OPENING");
  const cashIn = sumAmount("IN");
  const cashOut = sumAmount("OUT");
  const expectedCash = subtractDecimal(addDecimals([openingCash, cashIn, cashSales]), addDecimals([cashOut, cashRefunds]));
  const expectedTransfer = subtractDecimal(transferSales, transferRefunds);
  const sales = sumAmount("PAYMENT");
  const refundTotal = sumAmount("REFUND");
  return {
    openingCash, cashIn, cashOut, cashSales, transferSales, cashRefunds, transferRefunds, expectedCash, expectedTransfer,
    sales, refundTotal, netSales: subtractDecimal(sales, refundTotal),
    billCount: entries.filter((entry) => entry.kind === "PAYMENT").length,
    refundCount: entries.filter((entry) => entry.kind === "REFUND").length
  };
};

async function setup(c: Context<AppBindings>, deps: AppDependencies) {
  const db = deps.db;
  if (!db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) throw new AppError("validation_failed", "Branch ID must be a UUID", 400);
  const [location] = await db.select().from(locations).where(and(eq(locations.organizationId, access.organizationId), eq(locations.id, id.data))).limit(1);
  if (!location) throw new AppError("location_not_found", "Branch was not found", 404);
  await requireLocationAccess(db, access, location.id);
  const [organization] = await db.select({ currency: organizations.baseCurrency }).from(organizations).where(eq(organizations.id, access.organizationId)).limit(1);
  if (!organization) throw new AppError("organization_not_found", "Organization was not found", 404);
  const scope = { organizationId: access.organizationId, locationId: location.id };
  return { db, access, location, scope, currency: organization.currency };
}

async function readPendingTickets(db: DbReader, scope: RegisterScope, latestCalendarDate?: string) {
  return db.select({ id: tickets.id, number: tickets.number, label: tickets.label })
    .from(tickets).where(and(
      eq(tickets.organizationId, scope.organizationId), eq(tickets.locationId, scope.locationId),
      eq(tickets.status, "OPEN"), latestCalendarDate ? sql`${tickets.businessDate} <= ${latestCalendarDate}` : undefined
    )).orderBy(tickets.createdAt);
}

const flatten = (row: RegisterEntry) => ({
  id: row.id, kind: row.kind, amount: row.amount, referenceId: row.referenceId, ...row.payload, reason: row.reason,
  createdAt: row.createdAt, createdByUserId: row.createdByUserId
});

export async function getDayClose(c: Context<AppBindings>, deps: AppDependencies) {
  const { db, location, scope, currency } = await setup(c, deps);
  const requested = c.req.query("businessDate");
  let fallback = businessDateForTimezone(location.timezone);
  if (!requested) {
    const [open] = await db.execute<{ businessDate: string }>(sql`select e.business_date::text as "businessDate" from supson_register_entries e
      where e.organization_id=${scope.organizationId} and e.location_id=${scope.locationId}
      and not exists (select 1 from supson_register_entries c where c.organization_id=e.organization_id and c.location_id=e.location_id and c.business_date=e.business_date and c.kind='CLOSE')
      order by e.business_date asc limit 1`);
    if (open) fallback = open.businessDate;
  }
  const date = dateSchema.safeParse(requested ?? fallback);
  if (!date.success) throw new AppError("invalid_date", "Expected YYYY-MM-DD", 400);
  const entries = await getRegisterEntries(db, scope, date.data);
  const close = entries.find((entry) => entry.kind === "CLOSE");
  const corrections = entries.filter((entry) => entry.kind === "CORRECTION").map(flatten);
  const refunds = entries.filter((entry) => entry.kind === "REFUND").map(flatten);
  const movements = entries.filter((entry) => ["OPENING", "IN", "OUT"].includes(entry.kind)).map(flatten);
  const pendingTickets = close?.payload.pendingTickets ?? await readPendingTickets(db, scope, requested ? date.data : undefined);
  return c.json({ data: {
    businessDate: date.data, currency, ...summarize(entries), pendingTickets, close: close ? flatten(close) : null, corrections, refunds, movements
  } });
}

export async function createCashMovement(c: Context<AppBindings>, deps: AppDependencies) {
  const { db, access, location, scope } = await setup(c, deps);
  const body = await parseJsonBody(c, cashMovementSchema);
  if (body.kind !== "OPENING" && (!body.reason || compareDecimals(body.amount, "0") <= 0)) {
    throw new AppError("cash_movement_validation_failed", "Cash in and out require a positive amount and reason", 400);
  }
  const idem = await readIdempotency(c, db, access, `register.movement:${location.id}`, body);
  if (idem.replay) return c.json(idem.replay.body, idem.replay.status as 200);
  const entry = await db.transaction(async (tx) => {
    await reserveIdempotency(tx, access, idem);
    const day = await writableRegisterDay(tx, scope, location.timezone);
    if (day !== body.businessDate) throw new AppError("business_day_mismatch", "Use the branch's active business day", 409);
    const entries = await getRegisterEntries(tx, scope, day);
    if (body.kind === "OPENING" && entries.some((current) => current.kind === "OPENING")) {
      throw new AppError("opening_float_exists", "Opening cash was already recorded", 409);
    }
    const values = { amount: body.amount, ...(body.reason ? { reason: body.reason } : {}) };
    const movement = await appendRegisterEntry(tx, scope, day, body.kind, access.actor.userId, values);
    await writeAudit(tx, { organizationId: scope.organizationId, actorUserId: access.actor.userId, action: "CREATE", entityType: "cash_movement", entityId: movement.id, requestId: c.get("requestId"), metadata: { locationId: scope.locationId, businessDate: day, kind: body.kind } });
    const data = flatten(movement);
    await completeIdempotency(tx, access, idem, 201, { data });
    return data;
  });
  return c.json({ data: entry }, 201);
}

export async function createDayClose(c: Context<AppBindings>, deps: AppDependencies) {
  return submitClose(c, deps, false);
}
export async function correctDayClose(c: Context<AppBindings>, deps: AppDependencies) {
  return submitClose(c, deps, true);
}
async function submitClose(c: Context<AppBindings>, deps: AppDependencies, correction: boolean) {
  const { db, access, location, scope } = await setup(c, deps);
  const body = await parseJsonBody(c, closeSchema);
  const idem = await readIdempotency(c, db, access, `register.${correction ? "correction" : "close"}:${location.id}`, body);
  if (idem.replay) return c.json(idem.replay.body, idem.replay.status as 200);
  const result = await db.transaction(async (tx) => {
    await reserveIdempotency(tx, access, idem);
    await lockRegister(tx, scope);
    const entries = await getRegisterEntries(tx, scope, body.businessDate);
    const original = entries.find((current) => current.kind === "CLOSE");
    if (!correction && original) throw new AppError("business_day_closed", "This day has already been closed", 409);
    if (correction && !original) throw new AppError("business_day_not_closed", "Close the day before correcting a count", 409);
    if (!correction && body.businessDate !== await writableRegisterDay(tx, scope, location.timezone)) {
      throw new AppError("business_day_mismatch", "Close the branch's active business day", 409);
    }
    const summary = summarize(entries);
    const cashDifference = subtractDecimal(body.actualCash, summary.expectedCash);
    const transferDifference = subtractDecimal(body.actualTransfer, summary.expectedTransfer);
    if ((correction || compareDecimals(cashDifference, "0") !== 0 || compareDecimals(transferDifference, "0") !== 0) && !body.reason) {
      throw new AppError("close_reason_required", "Give a reason for a difference or correction", 400);
    }
    const latest = entries.filter((entry) => entry.kind === "CORRECTION").at(-1) ?? original;
    const pendingTickets = original?.payload.pendingTickets ?? await readPendingTickets(tx, scope);
    const row = await appendRegisterEntry(tx, scope, body.businessDate, correction ? "CORRECTION" : "CLOSE", access.actor.userId, {
      ...(body.reason ? { reason: body.reason } : {}),
      ...(original ? { referenceId: original.id } : {}),
      payload: { businessDate: body.businessDate, ...summary, actualCash: body.actualCash, actualTransfer: body.actualTransfer, cashDifference, transferDifference, pendingTickets, previousEntryId: latest?.id ?? null }
    });
    await writeAudit(tx, { organizationId: scope.organizationId, actorUserId: access.actor.userId, action: "CREATE", entityType: correction ? "daily_close_correction" : "daily_close", entityId: row.id, requestId: c.get("requestId"), metadata: { businessDate: body.businessDate, locationId: scope.locationId, reason: body.reason, originalId: original?.id } });
    const data = flatten(row);
    await completeIdempotency(tx, access, idem, 201, { data });
    return data;
  });
  return c.json({ data: result }, 201);
}

export async function getReports(c: Context<AppBindings>, deps: AppDependencies) {
  const { db, location, scope, currency } = await setup(c, deps);
  const today = businessDateForTimezone(location.timezone);
  const from = dateSchema.safeParse(c.req.query("from") ?? today);
  const to = dateSchema.safeParse(c.req.query("to") ?? today);
  if (!from.success || !to.success || to.data < from.data || Date.parse(to.data) - Date.parse(from.data) > 365 * 86_400_000) {
    throw new AppError("invalid_report_range", "Use a valid date range of up to 366 days", 400);
  }
  const rows = await db.execute<RegisterEntry & { businessDate: string }>(sql`
    select id,kind,amount::text,reference_id as "referenceId",reason,payload,created_at as "createdAt",created_by_user_id as "createdByUserId",business_date::text as "businessDate"
    from supson_register_entries where organization_id=${scope.organizationId} and location_id=${scope.locationId}
      and business_date between ${from.data} and ${to.data} order by business_date,created_at,id
  `);
  const days = new Map<string, RegisterEntry[]>();
  for (const row of rows) {
    const entries = days.get(row.businessDate);
    if (entries) entries.push(row);
    else days.set(row.businessDate, [row]);
  }
  const salesByDay = Array.from(days, ([businessDate, entries]) => ({ businessDate, ...summarize(entries) }));
  const [products, hours, totals, kitchen] = await Promise.all([
    db.execute<{ productId: string; name: string; quantity: string; sales: string }>(sql`
      select item->>'productId' as "productId",max(item->>'name') as name,sum((item->>'quantity')::numeric)::text as quantity,sum((item->>'total')::numeric)::text as sales
      from supson_receipt_snapshots r, lateral jsonb_array_elements(r.snapshot->'items') item
      where r.organization_id=${scope.organizationId} and r.location_id=${scope.locationId} and r.business_date between ${from.data} and ${to.data}
      group by item->>'productId' order by sum((item->>'quantity')::numeric) desc, name limit 50
    `),
    db.execute<{ hour: number; bills: number; sales: string }>(sql`
      select extract(hour from ((snapshot->>'paidAt')::timestamptz at time zone ${location.timezone}))::int as hour,
        count(*)::int as bills, sum((snapshot->>'total')::numeric)::text as sales
      from supson_receipt_snapshots where organization_id=${scope.organizationId} and location_id=${scope.locationId}
        and business_date between ${from.data} and ${to.data} group by hour order by hour
    `),
    db.execute<{ discountTotal: string; taxTotal: string }>(sql`
      select coalesce(sum((snapshot->>'discountTotal')::numeric),0)::text as "discountTotal",
        coalesce(sum((snapshot->>'taxTotal')::numeric),0)::text as "taxTotal"
      from supson_receipt_snapshots where organization_id=${scope.organizationId} and location_id=${scope.locationId}
        and business_date between ${from.data} and ${to.data}
    `),
    db.execute<{ stationId: string; stationName: string; readyTransitions: number; averageSecondsFromDispatch: number }>(sql`
      select j.station_id as "stationId",ks.name as "stationName",count(*)::int as "readyTransitions",
        round(avg(extract(epoch from (a.created_at - j.created_at))))::int as "averageSecondsFromDispatch"
      from audit_logs a join kitchen_job_items ki on ki.id::text=coalesce(a.metadata->>'movedItemId', a.entity_id) and ki.organization_id=a.organization_id
        join kitchen_jobs j on j.id=ki.kitchen_job_id and j.organization_id=a.organization_id
        join kitchen_stations ks on ks.id=j.station_id and ks.organization_id=j.organization_id
      where a.organization_id=${scope.organizationId} and j.location_id=${scope.locationId} and a.entity_type='kitchen_job_item'
        and a.metadata->>'toStatus'='READY'
        and (a.created_at at time zone ${location.timezone})::date between ${from.data} and ${to.data}
      group by j.station_id,ks.name order by ks.name
    `)
  ]);
  const financials = totals[0] ?? { discountTotal: "0.000000", taxTotal: "0.000000" };
  return c.json({ data: {
    from: from.data, to: to.data, currency, ...summarize(rows), ...financials,
    salesByDay, popularItems: products, busyHours: hours, kitchen, profit: null,
    salesBasis: "pilot register snapshots; popular items and busy hours are gross before refunds"
  } });
}
