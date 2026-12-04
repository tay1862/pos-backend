import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import type { Database } from "../../db";
import { receiptPrinters } from "../../db/pilot-kitchen-schema";
import { employeeLocations, employeeRoles, employees, locations, organizationMemberships, roles } from "../../db/schema";
import type { AppBindings, AppDependencies } from "../../http/context";
import { parseJsonBody } from "../../http/validation";
import { AppError } from "../../infra/errors";
import { writeAudit } from "../audit/service";
import { requireLocationAccess, requireOrganizationAccess, type OrganizationAccess } from "../platform/access";

const assignmentSchema = z.object({ employeeId: z.string().uuid().nullable() });
type Reader = Pick<Database, "select">;

function requireDb(deps: AppDependencies) {
  if (!deps.db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  return deps.db;
}

function locationIdFrom(c: Context<AppBindings>) {
  const parsed = z.string().uuid().safeParse(c.req.param("id"));
  if (!parsed.success) throw new AppError("validation_failed", "Location ID must be a UUID", 400);
  return parsed.data;
}

async function requireActiveLocation(db: Reader, organizationId: string, locationId: string) {
  const [row] = await db.select({ id: locations.id }).from(locations)
    .where(and(eq(locations.organizationId, organizationId), eq(locations.id, locationId), eq(locations.active, true))).limit(1);
  if (!row) throw new AppError("location_not_found", "Location was not found or inactive", 404);
}

// Re-evaluate eligibility at use time, so deactivating an account or removing the
// Manager duty takes effect even though the designation row may still exist.
function eligibleManagerLocations(db: Reader) {
  return db.select({ employeeId: employees.id, userId: employees.userId, locationId: employeeLocations.locationId,
    organizationId: employees.organizationId })
    .from(employees)
    .innerJoin(employeeLocations, and(eq(employeeLocations.organizationId, employees.organizationId), eq(employeeLocations.employeeId, employees.id)))
    .innerJoin(locations, and(eq(locations.organizationId, employeeLocations.organizationId), eq(locations.id, employeeLocations.locationId), eq(locations.active, true)))
    .innerJoin(organizationMemberships, and(eq(organizationMemberships.organizationId, employees.organizationId),
      eq(organizationMemberships.userId, employees.userId), eq(organizationMemberships.status, "ACTIVE"), eq(organizationMemberships.isOwner, false)))
    .innerJoin(employeeRoles, and(eq(employeeRoles.organizationId, employees.organizationId), eq(employeeRoles.employeeId, employees.id)))
    .innerJoin(roles, and(eq(roles.organizationId, employeeRoles.organizationId), eq(roles.id, employeeRoles.roleId),
      eq(roles.name, "Manager"), eq(roles.system, false)))
    .where(eq(employees.active, true)).as("eligible_manager_locations");
}

async function designatedPrinters(db: Reader, organizationId: string, filter: { locationId?: string; userId?: string }) {
  const eligible = eligibleManagerLocations(db);
  return await db.select({ locationId: receiptPrinters.locationId, employeeId: receiptPrinters.employeeId,
    userId: eligible.userId }).from(receiptPrinters)
    .innerJoin(eligible, and(eq(eligible.organizationId, receiptPrinters.organizationId), eq(eligible.employeeId, receiptPrinters.employeeId),
      eq(eligible.locationId, receiptPrinters.locationId)))
    .where(and(eq(receiptPrinters.organizationId, organizationId),
      filter.locationId ? eq(receiptPrinters.locationId, filter.locationId) : undefined,
      filter.userId ? eq(eligible.userId, filter.userId) : undefined));
}

export async function listDesignatedReceiptPrinterLocations(db: Reader, access: OrganizationAccess) {
  const rows = await designatedPrinters(db, access.organizationId, { userId: access.actor.userId });
  return rows.map((row) => row.locationId);
}

export async function requireDesignatedReceiptPrinter(db: Reader, access: OrganizationAccess, locationId: string) {
  const [designated] = await designatedPrinters(db, access.organizationId, { locationId, userId: access.actor.userId });
  if (!designated) throw new AppError("receipt_printer_not_designated", "Only the Manager designated for this branch can print its receipts", 403);
}

export async function getReceiptPrinter(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "print.reprint");
  const locationId = locationIdFrom(c);
  await requireLocationAccess(db, access, locationId);
  await requireActiveLocation(db, access.organizationId, locationId);
  const [designated] = await designatedPrinters(db, access.organizationId, { locationId });
  return c.json({ data: { configured: Boolean(designated), canPrint: designated?.userId === access.actor.userId,
    employeeId: access.isOwner ? designated?.employeeId ?? null : null } });
}

export async function setReceiptPrinter(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the Owner can designate a receipt printer", 403);
  const { organizationId } = access;
  const locationId = locationIdFrom(c);
  const { employeeId } = await parseJsonBody(c, assignmentSchema);
  await requireActiveLocation(db, organizationId, locationId);

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`receipt-printer:${organizationId}:${locationId}`}, 0))`);
    const slot = and(eq(receiptPrinters.organizationId, organizationId), eq(receiptPrinters.locationId, locationId));
    const [previous] = await tx.select({ employeeId: receiptPrinters.employeeId }).from(receiptPrinters).where(slot).limit(1);
    if (employeeId) {
      await tx.select({ id: employees.id }).from(employees)
        .where(and(eq(employees.organizationId, organizationId), eq(employees.id, employeeId))).limit(1).for("update");
      const eligible = eligibleManagerLocations(tx);
      const [employee] = await tx.select({ id: eligible.employeeId }).from(eligible)
        .where(and(eq(eligible.organizationId, organizationId), eq(eligible.locationId, locationId), eq(eligible.employeeId, employeeId))).limit(1);
      if (!employee) throw new AppError("receipt_printer_employee_ineligible", "Choose an active Manager assigned to this branch", 400);
      if (previous?.employeeId === employeeId) return;
      await tx.insert(receiptPrinters).values({ organizationId, locationId, employeeId }).onConflictDoUpdate({
        target: [receiptPrinters.organizationId, receiptPrinters.locationId], set: { employeeId }
      });
    } else {
      if (!previous) return;
      await tx.delete(receiptPrinters).where(slot);
    }
    await writeAudit(tx, { organizationId, actorUserId: access.actor.userId, action: "UPDATE",
      entityType: "receipt_printer", entityId: locationId, requestId: c.get("requestId"),
      metadata: { locationId, previousEmployeeId: previous?.employeeId ?? null, employeeId } });
  });
  return c.json({ data: { configured: employeeId !== null, canPrint: false, employeeId } });
}
