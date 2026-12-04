import { sql } from "drizzle-orm";
import type { Database } from "../../db";
import { businessDateForTimezone } from "../../domain/business-date";
import { AppError } from "../../infra/errors";

type Executor = Pick<Database, "execute">;
export interface RegisterScope { organizationId: string; locationId: string; }
export type RegisterKind = "OPENING" | "IN" | "OUT" | "PAYMENT" | "REFUND" | "CLOSE" | "CORRECTION";
export interface RegisterEntry extends Record<string, unknown> {
  id: string;
  kind: RegisterKind;
  amount: string | null;
  referenceId: string | null;
  reason: string | null;
  createdAt: string | Date;
  createdByUserId: string | null;
  payload: Record<string, unknown>;
}

export async function lockRegister(db: Executor, scope: RegisterScope) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`register:${scope.organizationId}:${scope.locationId}`}, 0))`);
}

export async function writableRegisterDay(db: Executor, scope: RegisterScope, timezone: string) {
  await lockRegister(db, scope);
  const [open] = await db.execute<{ businessDate: string }>(sql`
    select e.business_date::text as "businessDate" from supson_register_entries e
    where e.organization_id = ${scope.organizationId} and e.location_id = ${scope.locationId}
      and e.kind in ('OPENING','IN','OUT','PAYMENT','REFUND')
      and not exists (select 1 from supson_register_entries c where c.organization_id=e.organization_id
        and c.location_id=e.location_id and c.business_date=e.business_date and c.kind='CLOSE')
    order by e.business_date asc limit 1
  `);
  if (open) return open.businessDate;
  const today = businessDateForTimezone(timezone);
  const [closed] = await db.execute<{ id: string }>(sql`select id from supson_register_entries where organization_id=${scope.organizationId} and location_id=${scope.locationId} and business_date=${today} and kind='CLOSE' limit 1`);
  if (closed) throw new AppError("business_day_closed", "This branch's register already closed today", 409);
  return today;
}

export async function appendRegisterEntry(db: Executor, scope: RegisterScope, businessDate: string, kind: RegisterKind, actorId: string, fields: {
  amount?: string; referenceId?: string; reason?: string; payload?: Record<string, unknown>;
} = {}) {
  const [entry] = await db.execute<RegisterEntry>(sql`
    insert into supson_register_entries (organization_id,location_id,business_date,kind,amount,reference_id,reason,payload,created_by_user_id)
    values (${scope.organizationId},${scope.locationId},${businessDate},${kind},${fields.amount ?? null},${fields.referenceId ?? null},${fields.reason ?? null},${JSON.stringify(fields.payload ?? {})}::jsonb,${actorId})
    returning id,kind,amount::text,reference_id as "referenceId",reason,payload,created_at as "createdAt",created_by_user_id as "createdByUserId"
  `);
  if (!entry) throw new AppError("register_write_failed", "Could not post register entry", 500);
  return entry;
}

export async function getRegisterEntries(db: Executor, scope: RegisterScope, businessDate: string) {
  return db.execute<RegisterEntry>(sql`
    select id,kind,amount::text,reference_id as "referenceId",reason,payload,created_at as "createdAt",created_by_user_id as "createdByUserId"
    from supson_register_entries
    where organization_id=${scope.organizationId} and location_id=${scope.locationId} and business_date=${businessDate}
    order by created_at,id
  `);
}
