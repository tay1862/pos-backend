import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import { locations, organizations } from "../../db/schema";
import type { AppBindings, AppDependencies } from "../../http/context";
import { AppError } from "../../infra/errors";
import { validCalendarDate } from "../catalog/pilot";
import { requireLocationAccess, requireOrganizationAccess } from "../platform/access";

const rangeInput = z.object({
  locationId: z.string().uuid(),
  from: z.string().refine(validCalendarDate),
  to: z.string().refine(validCalendarDate)
});
type DailyRow = { businessDate: string; billCount: number; subtotal: string; discountTotal: string; taxTotal: string; salesTotal: string };
type TenderRow = { method: string; received: string; refunded: string };
type PopularRow = { productName: string; quantity: string; amount: string };
type HourRow = { hour: number; billCount: number; salesTotal: string };
type KitchenRow = { stationName: string; completedPortions: string; averageSeconds: number };
type RefundRow = { id: string; billId: string; method: string; amount: string; reason: string; createdAt: string };

export async function operationsReport(c: Context<AppBindings>, deps: AppDependencies) {
  if (!deps.db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  const db = deps.db;
  const access = await requireOrganizationAccess(c, db, "reports.view");
  const parsed = rangeInput.safeParse(c.req.query());
  if (!parsed.success) throw new AppError("validation_failed", "Provide locationId and valid from/to dates", 400, parsed.error.issues);
  const { locationId, from, to } = parsed.data;
  const span = Date.parse(to) - Date.parse(from);
  if (span < 0 || span > 30 * 86_400_000) throw new AppError("report_range", "Choose an inclusive range of up to 31 days", 400);
  const org = access.organizationId;
  await requireLocationAccess(db, access, locationId);
  const [location] = await db.select({ currency: organizations.baseCurrency, timezone: organizations.timezone })
    .from(locations).innerJoin(organizations, eq(organizations.id, locations.organizationId))
    .where(and(eq(locations.organizationId, org), eq(locations.id, locationId))).limit(1);
  if (!location) throw new AppError("location_not_found", "Location was not found", 404);
  const tz = location.timezone;
  const startsAt = sql`(${from}::date::timestamp at time zone ${tz})`;
  const endsAt = sql`((${to}::date + 1)::timestamp at time zone ${tz})`;
  // A receipt snapshot also represents a settled zero-total comped bill.
  // Modern bills use the same trading date as register close, including after midnight.
  // Existing bills without snapshots fall back to their legacy settlement timestamp.
  const paidCte = sql`
    with settled as (
      select b.id,b.total,b.subtotal,b.discount_total,b.tax_total,
        coalesce(receipt.created_at,p.settled_at) as settled_at,
        coalesce(receipt.business_date,(p.settled_at at time zone ${tz})::date) as business_date
      from bills b
      join tickets t on t.organization_id=b.organization_id and t.id=b.ticket_id
      left join supson_receipt_snapshots receipt on receipt.organization_id=b.organization_id and receipt.bill_id=b.id and receipt.location_id=t.location_id
      left join lateral (
        select max(created_at) as settled_at, sum(amount) as collected
        from payments where organization_id=b.organization_id and bill_id=b.id
      ) p on receipt.bill_id is null
      where b.organization_id=${org}::uuid and t.location_id=${locationId}::uuid
        and b.status='ISSUED' and (receipt.bill_id is not null or p.collected >= b.total)
    ), paid as (
      select * from settled where business_date between ${from}::date and ${to}::date
    )`;
  const refundCte = sql`
    select r.id,p.bill_id,p.method,r.amount,r.reason,r.created_at
    from refunds r
    join payments p on p.organization_id=r.organization_id and p.id=r.payment_id
    join bills b on b.organization_id=p.organization_id and b.id=p.bill_id
    join tickets t on t.organization_id=b.organization_id and t.id=b.ticket_id
    left join lateral (
      select entry.business_date
      from supson_register_entries entry
      where entry.organization_id=r.organization_id and entry.location_id=t.location_id
        and entry.kind='REFUND' and entry.reference_id=b.id and (entry.payload->'refundIds') ? r.id::text
      order by entry.created_at desc
      limit 1
    ) refund_day on true
    where r.organization_id=${org}::uuid and t.location_id=${locationId}::uuid
      and r.status='COMPLETED'
      and coalesce(refund_day.business_date,(r.created_at at time zone ${tz})::date) between ${from}::date and ${to}::date
  `;
  const daily = await db.execute<DailyRow>(sql`
    ${paidCte}
    select business_date::text as "businessDate",
      count(*)::int as "billCount",sum(subtotal)::text as "subtotal",
      sum(discount_total)::text as "discountTotal",sum(tax_total)::text as "taxTotal",sum(total)::text as "salesTotal"
    from paid group by 1 order by 1
  `);
  const tenders = await db.execute<TenderRow>(sql`
    with flows as (
      select p.method, p.amount as received, 0::numeric as refunded
      from payments p
      join bills b on b.organization_id=p.organization_id and b.id=p.bill_id
      join tickets t on t.organization_id=b.organization_id and t.id=b.ticket_id
      left join supson_receipt_snapshots receipt on receipt.organization_id=p.organization_id and receipt.bill_id=p.bill_id
        and receipt.location_id=t.location_id and receipt.created_at=p.created_at
      where p.organization_id=${org}::uuid and t.location_id=${locationId}::uuid
        and coalesce(receipt.business_date,(p.created_at at time zone ${tz})::date) between ${from}::date and ${to}::date
      union all
      select method, 0::numeric, amount from (${refundCte}) returned
    )
    select method, sum(received)::text as received, sum(refunded)::text as refunded from flows group by method order by method
  `);
  const popular = await db.execute<PopularRow>(sql`
    ${paidCte}
    select oi.product_name_snapshot as "productName", sum(bi.quantity)::text as "quantity", sum(bi.total)::text as "amount"
    from paid p join bill_items bi on bi.bill_id=p.id and bi.organization_id=${org}::uuid
    join order_items oi on oi.id=bi.order_item_id and oi.organization_id=bi.organization_id
    group by oi.product_id,oi.product_name_snapshot order by sum(bi.quantity) desc,oi.product_name_snapshot limit 50
  `);
  const busyHours = await db.execute<HourRow>(sql`
    ${paidCte} select extract(hour from settled_at at time zone ${tz})::int as "hour",
      count(*)::int as "billCount",sum(total)::text as "salesTotal"
    from paid group by 1 order by 1
  `);
  const kitchen = await db.execute<KitchenRow>(sql`
    with ready as (
      select a.entity_id, a.created_at, a.metadata->>'stationId' as station_id,
        (a.metadata->>'quantity')::numeric as quantity
      from audit_logs a
      where a.organization_id=${org}::uuid and a.entity_type='kitchen_job_item'
        and a.metadata->>'locationId'=${locationId}
        and a.metadata->>'toStatus'='READY'
        and a.metadata->>'quantity' ~ '^[0-9]+([.][0-9]+)?$'
        and a.created_at >= ${startsAt} and a.created_at < ${endsAt}
    )
    select s.name as "stationName", sum(r.quantity)::text as "completedPortions",
      round(sum(extract(epoch from r.created_at-p.started_at) * r.quantity) / nullif(sum(r.quantity),0))::int as "averageSeconds"
    from ready r
    join kitchen_stations s on s.organization_id=${org}::uuid and s.location_id=${locationId}::uuid and s.id::text=r.station_id
    join lateral (
      select max(p.created_at) as started_at
      from audit_logs p
      where p.organization_id=s.organization_id and p.entity_type='kitchen_job_item'
        and p.metadata->>'locationId'=${locationId} and p.metadata->>'stationId'=r.station_id
        and p.metadata->>'movedItemId'=r.entity_id and p.metadata->>'toStatus'='PREPARING'
        and p.created_at <= r.created_at
    ) p on p.started_at is not null
    group by s.id,s.name order by s.name
  `);
  const refundRows = await db.execute<RefundRow>(sql`
    select id,bill_id as "billId",method,amount::text,reason,created_at::text as "createdAt"
    from (${refundCte}) r order by created_at desc,id limit 501
  `);
  return c.json({
    data: {
      from, to, locationId, businessTimezone: tz, currency: location.currency,
      basis: "REGISTER_BUSINESS_DATE_OR_LEGACY_SETTLEMENT_DATE", kitchenBasis: "LOCAL_READY_DATE", daily, tenders, popular, busyHours, kitchen,
      refunds: refundRows.slice(0,500), refundsTruncated: refundRows.length > 500,
      ...(access.isOwner ? { profit: { available: false, reason: "TRANSACTION_COST_SNAPSHOTS_MISSING" } } : {})
    }
  });
}
