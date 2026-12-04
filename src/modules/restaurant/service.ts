import { and, asc, eq, exists, getTableColumns, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Context } from "hono";
import { z } from "zod";
import type { Database } from "../../db";
import {
  catalogCategories,
  employeeLocations,
  employees,
  idempotencyKeys,
  kitchenJobItems,
  kitchenJobs,
  kitchenStations,
  locations,
  orderItems,
  orders,
  printJobs,
  products,
  tickets
} from "../../db/schema";
import { employeeKitchenStations, kitchenCategoryRoutes } from "../../db/pilot-kitchen-schema";
import { AppError } from "../../infra/errors";
import { sha256Hex } from "../../infra/crypto";
import type { AppBindings, AppDependencies } from "../../http/context";
import { parseJsonBody } from "../../http/validation";
import { writeAudit } from "../audit/service";
import { listEffectiveOrganizationPermissions, requireLocationAccess, requireOrganizationAccess, type OrganizationAccess } from "../platform/access";
import { compareDecimals, subtractDecimal } from "../sales/decimal";
import { isPositiveDecimalString } from "../sales/decimal-input";
import { canTransitionKitchenJobItem, planKitchenQuantityTransition } from "./kitchen-state";
import { listDesignatedReceiptPrinterLocations, requireDesignatedReceiptPrinter } from "./receipt-printer";

const stationCreateSchema = z.object({
  locationId: z.string().uuid(),
  code: z.string().min(1).max(32),
  name: z.string().min(1),
  active: z.boolean().default(true)
});

const stationUpdateSchema = stationCreateSchema.partial().extend({ version: z.number().int().positive() });

const dispatchSchema = z.object({
  stationId: z.string().uuid().optional(),
  items: z.array(z.object({ orderItemId: z.string().uuid(), quantity: z.string().refine(isPositiveDecimalString, "Quantity must be greater than zero") })).optional()
});

const transitionSchema = z.object({
  status: z.enum(["QUEUED", "PREPARING", "READY", "SERVED"]),
  version: z.number().int().positive(),
  quantity: z.string().refine(isPositiveDecimalString, "Quantity must be greater than zero").optional()
});

const routeSchema = z.object({
  locationId: z.string().uuid(), categoryId: z.string().uuid(), stationId: z.string().uuid().nullable()
});
const assignmentSchema = z.object({ stationIds: z.array(z.string().uuid()).max(60) });

const claimSchema = z.object({ workerId: z.string().min(1) });
const ackSchema = z.object({ success: z.boolean(), message: z.string().optional() });
const reprintSchema = z.object({ reason: z.string().min(1) });

export async function listKitchenStations(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, ["catalog.view", "kitchen.view", "kitchen.stations.manage"]);
  const rows = await db.select().from(kitchenStations).where(and(eq(kitchenStations.organizationId, access.organizationId), access.isOwner ? undefined : inArray(kitchenStations.locationId, access.locationIds))).orderBy(asc(kitchenStations.name));
  return c.json({ data: rows });
}

export async function createKitchenStation(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "kitchen.stations.manage");
  const body = await parseJsonBody(c, stationCreateSchema);
  const [location] = await db.select({ id: locations.id }).from(locations).where(and(eq(locations.organizationId, access.organizationId), eq(locations.id, body.locationId), eq(locations.active, true))).limit(1);
  if (!location) throw new AppError("location_not_found", "Location was not found or inactive", 404);
  await requireLocationAccess(db, access, body.locationId);
  const [created] = await db.insert(kitchenStations).values({ ...body, code: body.code.toUpperCase(), organizationId: access.organizationId }).returning();

  await writeAudit(db, auditInput(c, access, "CREATE", "kitchen_station", created?.id));
  return c.json({ data: created }, 201);
}

export async function updateKitchenStation(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "kitchen.stations.manage");
  const body = await parseJsonBody(c, stationUpdateSchema);
  const id = readId(c);
  const [existing] = await db.select({ locationId: kitchenStations.locationId }).from(kitchenStations)
    .where(and(eq(kitchenStations.organizationId, access.organizationId), eq(kitchenStations.id, id))).limit(1);
  if (!existing) throw new AppError("station_not_found", "Kitchen station was not found", 404);
  await requireLocationAccess(db, access, existing.locationId);
  if (body.locationId && body.locationId !== existing.locationId) {
    throw new AppError("station_location_fixed", "Create a new kitchen station instead of moving one to another location", 409);
  }
  if (body.locationId) {
    const [location] = await db.select({ id: locations.id }).from(locations).where(and(eq(locations.organizationId, access.organizationId), eq(locations.id, body.locationId), eq(locations.active, true))).limit(1);
    if (!location) throw new AppError("location_not_found", "Location was not found or inactive", 404);
    await requireLocationAccess(db, access, body.locationId);
  }
  await lockAggregate(db, `kitchen-routing:${access.organizationId}:${existing.locationId}`);
  const [updated] = await db
    .update(kitchenStations)
    .set({
      locationId: body.locationId,
      code: body.code?.toUpperCase(),
      name: body.name,
      active: body.active,
      version: sql`${kitchenStations.version} + 1`
    })
    .where(and(eq(kitchenStations.organizationId, access.organizationId), eq(kitchenStations.id, id), eq(kitchenStations.version, body.version)))
    .returning();

  if (!updated) throw new AppError("version_conflict", "Kitchen station was changed by another request", 409);
  await writeAudit(db, auditInput(c, access, "UPDATE", "kitchen_station", id));
  return c.json({ data: updated });
}

export async function listKitchenRouting(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "kitchen.stations.manage");
  const parsed = z.string().uuid().safeParse(c.req.query("locationId"));
  if (!parsed.success) throw new AppError("validation_failed", "locationId is required", 400);
  await requireLocationAccess(db, access, parsed.data);
  const rows = await db.select().from(kitchenCategoryRoutes)
    .where(and(eq(kitchenCategoryRoutes.organizationId, access.organizationId), eq(kitchenCategoryRoutes.locationId, parsed.data)));
  return c.json({ data: rows });
}

export async function setKitchenRouting(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "kitchen.stations.manage");
  const body = await parseJsonBody(c, routeSchema);
  const { organizationId } = access;
  await requireLocationAccess(db, access, body.locationId);
  const [category] = await db.select({ id: catalogCategories.id }).from(catalogCategories).where(and(
    eq(catalogCategories.organizationId, organizationId), eq(catalogCategories.id, body.categoryId)
  )).limit(1);
  if (!category) throw new AppError("category_not_found", "Menu category was not found", 404);
  await db.transaction(async (tx) => {
    const routeFilter = and(eq(kitchenCategoryRoutes.organizationId, organizationId),
      eq(kitchenCategoryRoutes.locationId, body.locationId), eq(kitchenCategoryRoutes.categoryId, body.categoryId));
    await lockAggregate(tx, `kitchen-routing:${organizationId}:${body.locationId}`);
    const [previous] = await tx.select({ stationId: kitchenCategoryRoutes.stationId }).from(kitchenCategoryRoutes).where(routeFilter).limit(1);
    if (body.stationId) {
      const [station] = await tx.select({ id: kitchenStations.id }).from(kitchenStations).where(and(
        eq(kitchenStations.organizationId, organizationId), eq(kitchenStations.locationId, body.locationId),
        eq(kitchenStations.id, body.stationId), eq(kitchenStations.active, true)
      )).limit(1);
      if (!station) throw new AppError("station_not_found", "Choose an active station in this location", 404);
      await tx.insert(kitchenCategoryRoutes).values({ ...body, stationId: body.stationId, organizationId }).onConflictDoUpdate({
        target: [kitchenCategoryRoutes.organizationId, kitchenCategoryRoutes.locationId, kitchenCategoryRoutes.categoryId],
        set: { stationId: body.stationId }
      });
    } else {
      await tx.delete(kitchenCategoryRoutes).where(routeFilter);
    }
    await writeAudit(tx, { ...auditInput(c, access, "UPDATE", "kitchen_category_route", body.categoryId),
      metadata: { locationId: body.locationId, previousStationId: previous?.stationId ?? null, stationId: body.stationId } });
  });
  return c.json({ data: { ...body, organizationId } });
}

export async function setEmployeeKitchenStations(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the Owner can assign kitchen stations", 403);
  const id = z.string().uuid().safeParse(readId(c));
  if (!id.success) throw new AppError("validation_failed", "Employee ID must be a UUID", 400);
  const { stationIds } = await parseJsonBody(c, assignmentSchema);
  if (new Set(stationIds).size !== stationIds.length) throw new AppError("duplicate_assignment", "Station assignments must be unique", 400);
  const { organizationId } = access;
  await db.transaction(async (tx) => {
    const [employee] = await tx.select({ id: employees.id }).from(employees)
      .where(and(eq(employees.organizationId, organizationId), eq(employees.id, id.data))).limit(1).for("update");
    if (!employee) throw new AppError("employee_not_found", "Employee was not found", 404);
    const found = stationIds.length ? await tx.select({ stationId: kitchenStations.id, locationId: kitchenStations.locationId })
      .from(kitchenStations)
      .innerJoin(employeeLocations, and(eq(employeeLocations.organizationId, kitchenStations.organizationId),
        eq(employeeLocations.locationId, kitchenStations.locationId), eq(employeeLocations.employeeId, id.data)))
      .where(and(eq(kitchenStations.organizationId, organizationId), eq(kitchenStations.active, true), inArray(kitchenStations.id, stationIds))) : [];
    if (found.length !== stationIds.length) throw new AppError("station_assignment_invalid", "Assign only active stations in the employee's locations", 400);
    const existingFilter = and(eq(employeeKitchenStations.organizationId, organizationId), eq(employeeKitchenStations.employeeId, id.data));
    const prior = await tx.select({ stationId: employeeKitchenStations.stationId }).from(employeeKitchenStations).where(existingFilter);
    await tx.delete(employeeKitchenStations).where(existingFilter);
    if (found.length) await tx.insert(employeeKitchenStations).values(found.map((station) => ({ organizationId, employeeId: id.data, ...station })));
    await writeAudit(tx, { ...auditInput(c, access, "UPDATE", "employee_kitchen_stations", id.data),
      metadata: { previousStationIds: prior.map((station) => station.stationId), stationIds } });
  });
  return c.json({ data: { id: id.data, stationIds } });
}

export async function dispatchKitchen(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "kitchen.dispatch");
  const orderId = readId(c);
  const body = await parseJsonBody(c, dispatchSchema);
  const idempotencyKey = c.req.header("Idempotency-Key");
  if (!idempotencyKey) throw new AppError("idempotency_key_required", "Idempotency-Key header is required", 400);
  const [authorizedOrder] = await db
    .select({ locationId: tickets.locationId })
    .from(orders)
    .innerJoin(tickets, and(eq(tickets.organizationId, orders.organizationId), eq(tickets.id, orders.ticketId)))
    .where(and(eq(orders.organizationId, access.organizationId), eq(orders.id, orderId))).limit(1);
  if (!authorizedOrder) throw new AppError("order_not_found", "Order was not found", 404);
  await requireLocationAccess(db, access, authorizedOrder.locationId);
  const idempotencyScope = `kitchen.dispatch:${orderId}`;
  const requestHash = await sha256Hex(JSON.stringify(body));
  const [existingIdempotency] = await db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.organizationId, access.organizationId), eq(idempotencyKeys.userId, access.actor.userId), eq(idempotencyKeys.scope, idempotencyScope), eq(idempotencyKeys.key, idempotencyKey))).limit(1);
  if (existingIdempotency) {
    if (existingIdempotency.requestHash !== requestHash) throw new AppError("idempotency_key_conflict", "Idempotency-Key was already used with a different payload", 409);
    if (existingIdempotency.responseStatus && existingIdempotency.responseBody) return c.json(existingIdempotency.responseBody, existingIdempotency.responseStatus as 200);
    throw new AppError("idempotency_key_in_progress", "Idempotent request is already in progress", 409);
  }

  const created = await db.transaction(async (tx) => {
    const [reserved] = await tx.insert(idempotencyKeys).values({ organizationId: access.organizationId, userId: access.actor.userId, key: idempotencyKey, scope: idempotencyScope, requestHash, expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24) }).onConflictDoNothing({ target: [idempotencyKeys.organizationId, idempotencyKeys.userId, idempotencyKeys.scope, idempotencyKeys.key] }).returning({ id: idempotencyKeys.id });
    if (!reserved) throw new AppError("idempotency_key_in_progress", "Idempotent request is already in progress", 409);
    const [order] = await tx.select().from(orders).where(and(eq(orders.organizationId, access.organizationId), eq(orders.id, orderId), eq(orders.status, "OPEN"))).limit(1);
    if (!order) throw new AppError("order_not_found", "Open order was not found", 404);
    await lockAggregate(tx, `ticket:${access.organizationId}:${order.ticketId}`);
    const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, order.ticketId), eq(tickets.status, "OPEN"))).limit(1);
    if (!ticket) throw new AppError("ticket_not_found", "Open ticket was not found", 404);
    await requireLocationAccess(tx as unknown as Database, access, ticket.locationId);
    await lockAggregate(tx, `order:${access.organizationId}:${orderId}`);
    await lockAggregate(tx, `kitchen-routing:${access.organizationId}:${ticket.locationId}`);
    const availableStations = await tx.select().from(kitchenStations).where(and(
      eq(kitchenStations.organizationId, access.organizationId), eq(kitchenStations.locationId, ticket.locationId), eq(kitchenStations.active, true)
    ));
    const stationsById = new Map(availableStations.map((station) => [station.id, station]));
    if (body.stationId && !stationsById.has(body.stationId)) {
      const [station] = await tx.select().from(kitchenStations).where(and(eq(kitchenStations.organizationId, access.organizationId), eq(kitchenStations.id, body.stationId), eq(kitchenStations.active, true))).limit(1);
      if (station) throw new AppError("station_location_mismatch", "Kitchen station belongs to another location", 409);
      throw new AppError("station_not_found", "Kitchen station was not found", 404);
    }
    const existingRounds = await tx.selectDistinct({ number: kitchenJobs.dispatchNumber }).from(kitchenJobs)
      .where(and(eq(kitchenJobs.organizationId, access.organizationId), eq(kitchenJobs.orderId, orderId)));
    const dispatchNumber = `K-${(existingRounds.length + 1).toString().padStart(4, "0")}`;
    const requestedItems = body.items ?? [];
    const requestedIds = requestedItems.map((item) => item.orderItemId);
    if (new Set(requestedIds).size !== requestedIds.length) {
      throw new AppError("duplicate_order_items", "An order item may appear only once per dispatch", 400);
    }
    const selectedItems =
      requestedItems.length > 0
        ? await Promise.all(
            requestedItems.map(async (requested) => {
              const [item] = await tx.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.id, requested.orderItemId), eq(orderItems.orderId, orderId), eq(orderItems.active, true))).limit(1);
              if (!item) throw new AppError("order_item_not_found", "Order item was not found", 404);
              return { item, quantity: requested.quantity };
            })
          )
        : (await tx.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.orderId, orderId), eq(orderItems.active, true)))).map((item) => ({ item, quantity: item.quantity }));

    const kitchenItems = [];
    for (const selected of selectedItems) {
      const dispatched = await dispatchedQuantity(tx, access.organizationId, selected.item.id);
      const remaining = subtractDecimal(selected.item.quantity, dispatched);
      const quantity = requestedItems.length > 0 ? selected.quantity : remaining;
      if (compareDecimals(quantity, "0.000000") <= 0) continue;
      if (compareDecimals(quantity, remaining) > 0) throw new AppError("quantity_overdispatched", "Kitchen quantity exceeds remaining order item quantity", 409);
      kitchenItems.push({ item: selected.item, quantity });
    }

    if (kitchenItems.length === 0) throw new AppError("nothing_to_dispatch", "No remaining items to dispatch", 409);

    const routing = await tx.select({ productId: products.id, categoryId: products.categoryId, stationId: kitchenCategoryRoutes.stationId })
      .from(products)
      .leftJoin(kitchenCategoryRoutes, and(eq(kitchenCategoryRoutes.organizationId, products.organizationId),
        eq(kitchenCategoryRoutes.categoryId, products.categoryId), eq(kitchenCategoryRoutes.locationId, ticket.locationId)))
      .where(and(eq(products.organizationId, access.organizationId), inArray(products.id, kitchenItems.map((entry) => entry.item.productId))));
    const routesByProduct = new Map(routing.map((route) => [route.productId, route]));
    const groups = new Map<string, typeof kitchenItems>();
    const missing: { orderItemId: string; categoryId: string | null; name: string }[] = [];
    for (const entry of kitchenItems) {
      const route = routesByProduct.get(entry.item.productId);
      // The explicit legacy station is allowed only as fallback for categories without a route.
      const stationId = route?.stationId ?? body.stationId;
      if (!stationId || !stationsById.has(stationId)) {
        missing.push({ orderItemId: entry.item.id, categoryId: route?.categoryId ?? null, name: entry.item.variantNameSnapshot });
        continue;
      }
      const entries = groups.get(stationId) ?? [];
      entries.push(entry);
      groups.set(stationId, entries);
    }
    if (missing.length) throw new AppError("category_station_unmapped", "Assign every item to an active kitchen station before sending", 409, missing);

    const dispatches = [];
    for (const [stationId, entries] of groups) {
      const station = stationsById.get(stationId);
      if (!station) throw new AppError("station_not_found", "Kitchen station was not found", 404);
      const [job] = await tx.insert(kitchenJobs).values({
        organizationId: access.organizationId, locationId: ticket.locationId, ticketId: ticket.id, orderId,
        stationId, dispatchNumber, createdByUserId: access.actor.userId
      }).returning();
      if (!job) throw new AppError("kitchen_job_create_failed", "Unable to create kitchen job", 500);
      await tx.insert(kitchenJobItems).values(entries.map((entry) => ({
        organizationId: access.organizationId, kitchenJobId: job.id, orderItemId: entry.item.id, quantity: entry.quantity
      })));
      const payload = { type: "KITCHEN", ticketNumber: ticket.number, ticketLabel: ticket.label, dispatchNumber,
        stationName: station.name, items: entries.map((entry) => ({ name: entry.item.variantNameSnapshot, quantity: entry.quantity,
          note: entry.item.note, modifiers: entry.item.modifiers.map(({ name }) => name) })) };
      const [printJob] = await tx.insert(printJobs).values({
        organizationId: access.organizationId, locationId: ticket.locationId, type: "KITCHEN", kitchenJobId: job.id, payload
      }).returning();
      await writeAudit(tx, { ...auditInput(c, access, "CREATE", "kitchen_job", job.id),
        metadata: { locationId: ticket.locationId, ticketId: ticket.id, orderId, stationId, dispatchNumber } });
      dispatches.push({ job, printJob });
    }
    const first = dispatches[0];
    if (!first) throw new AppError("nothing_to_dispatch", "No remaining items to dispatch", 409);
    const response = { ...first, dispatches };
    await tx.update(idempotencyKeys).set({ responseStatus: 201, responseBody: { data: response } })
      .where(and(eq(idempotencyKeys.organizationId, access.organizationId), eq(idempotencyKeys.userId, access.actor.userId),
        eq(idempotencyKeys.scope, idempotencyScope), eq(idempotencyKeys.key, idempotencyKey)));
    return response;
  });

  return c.json({ data: created }, 201);
}

const kitchenQuery = z.object({
  locationId: z.string().uuid().optional(),
  stationId: z.string().uuid().optional(),
  cursor: z.string().uuid().optional()
});
const activeKitchenStatuses = ["QUEUED", "PREPARING", "READY"] as const;
const kitchenJobPageSize = 100;

export async function listKitchenJobs(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, ["kitchen.view", "kitchen.update", "kitchen.serve"]);
  const query = kitchenQuery.safeParse(c.req.query());
  if (!query.success) throw new AppError("validation_failed", "Invalid kitchen queue filter", 400, query.error.issues);
  const { locationId, stationId, cursor } = query.data;
  if (locationId) await requireLocationAccess(db, access, locationId);

  const cursorJob = alias(kitchenJobs, "cursor_job");
  const cursorTuple = cursor ? db.select({ createdAt: cursorJob.createdAt, id: cursorJob.id }).from(cursorJob)
    .where(and(
      eq(cursorJob.organizationId, access.organizationId),
      eq(cursorJob.id, cursor),
      access.isOwner ? undefined : inArray(cursorJob.locationId, access.locationIds),
      locationId ? eq(cursorJob.locationId, locationId) : undefined,
      stationId ? eq(cursorJob.stationId, stationId) : undefined
    )) : undefined;

  const rows = await db.select({
    ...getTableColumns(kitchenJobs),
    ticketLabel: tickets.label,
    ticketNumber: tickets.number,
    stationName: kitchenStations.name
  })
    .from(kitchenJobs)
    .innerJoin(tickets, and(eq(tickets.organizationId, kitchenJobs.organizationId), eq(tickets.id, kitchenJobs.ticketId)))
    .innerJoin(kitchenStations, and(eq(kitchenStations.organizationId, kitchenJobs.organizationId), eq(kitchenStations.id, kitchenJobs.stationId)))
    .where(and(
      eq(kitchenJobs.organizationId, access.organizationId),
      access.isOwner ? undefined : inArray(kitchenJobs.locationId, access.locationIds),
      locationId ? eq(kitchenJobs.locationId, locationId) : undefined,
      stationId ? eq(kitchenJobs.stationId, stationId) : undefined,
      exists(db.select({ id: kitchenJobItems.id }).from(kitchenJobItems).where(and(
        eq(kitchenJobItems.organizationId, kitchenJobs.organizationId),
        eq(kitchenJobItems.kitchenJobId, kitchenJobs.id),
        or(inArray(kitchenJobItems.status, activeKitchenStatuses), and(eq(kitchenJobItems.status, "CANCELLED"),
          sql`${kitchenJobItems.updatedAt} > now() - interval '5 minutes'`))
      ))),
      cursorTuple ? sql`(${kitchenJobs.createdAt}, ${kitchenJobs.id}) > (${cursorTuple.getSQL()})` : undefined
    ))
    .orderBy(asc(kitchenJobs.createdAt), asc(kitchenJobs.id))
    .limit(kitchenJobPageSize + 1);
  const permissionSet = new Set(await listEffectiveOrganizationPermissions(db, access));
  const assignmentIds = new Set(await listWritableStationIds(db, access));
  const jobs = rows.slice(0, kitchenJobPageSize).map((job) => ({
    ...job,
    canUpdate: access.isOwner || (permissionSet.has("kitchen.update") && assignmentIds.has(job.stationId)),
    canServe: access.isOwner || permissionSet.has("kitchen.serve")
  }));
  const items = jobs.length ? await db.select({
    ...getTableColumns(kitchenJobItems),
    name: orderItems.variantNameSnapshot,
    productName: orderItems.productNameSnapshot,
    note: orderItems.note,
    modifiers: orderItems.modifiers
  })
    .from(kitchenJobItems)
    .innerJoin(orderItems, and(eq(orderItems.organizationId, kitchenJobItems.organizationId), eq(orderItems.id, kitchenJobItems.orderItemId)))
    .where(and(eq(kitchenJobItems.organizationId, access.organizationId), inArray(kitchenJobItems.kitchenJobId, jobs.map((job) => job.id))))
    .orderBy(asc(kitchenJobItems.createdAt), asc(kitchenJobItems.id)) : [];
  const nextCursor = rows.length > kitchenJobPageSize ? jobs.at(-1)?.id ?? null : null;
  return c.json({ data: { jobs, items, nextCursor } });
}

export async function transitionKitchenJobItem(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const id = readId(c);
  const body = await parseJsonBody(c, transitionSchema);
  const access = await requireOrganizationAccess(c, db, body.status === "SERVED" ? "kitchen.serve" : "kitchen.update");

  const changed = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ item: kitchenJobItems, locationId: kitchenJobs.locationId, stationId: kitchenJobs.stationId, orderId: kitchenJobs.orderId })
      .from(kitchenJobItems)
      .innerJoin(kitchenJobs, and(eq(kitchenJobs.organizationId, kitchenJobItems.organizationId), eq(kitchenJobs.id, kitchenJobItems.kitchenJobId)))
      .where(and(eq(kitchenJobItems.organizationId, access.organizationId), eq(kitchenJobItems.id, id))).limit(1);
    if (!current) throw new AppError("kitchen_item_not_found", "Kitchen job item was not found", 404);
    await requireLocationAccess(tx as unknown as Database, access, current.locationId);
    if (!access.isOwner && body.status !== "SERVED") {
      const assigned = await listWritableStationIds(tx as unknown as Database, access);
      if (!assigned.includes(current.stationId)) throw new AppError("kitchen_station_read_only", "You may only edit an assigned station", 403);
    }
    if (current.item.version !== body.version) {
      throw new AppError("version_conflict", "Kitchen job item was changed by another request", 409);
    }
    if (!canTransitionKitchenJobItem(current.item.status, body.status)) {
      throw new AppError("invalid_kitchen_transition", `Cannot move kitchen item from ${current.item.status} to ${body.status}`, 409);
    }

    await lockAggregate(tx, `order:${access.organizationId}:${current.orderId}`);
    const move = planKitchenQuantityTransition(current.item.quantity, body.quantity);
    if (!move) throw new AppError("kitchen_quantity_exceeds_item", "Quantity exceeds the remaining quantity in this kitchen status", 409);
    const { quantity, remainderQuantity, partial } = move;
    const [updated] = await tx
      .update(kitchenJobItems)
      .set({
        ...(partial ? { quantity: remainderQuantity } : { status: body.status }),
        updatedAt: new Date(),
        version: sql`${kitchenJobItems.version} + 1`
      })
      .where(and(eq(kitchenJobItems.organizationId, access.organizationId), eq(kitchenJobItems.id, id), eq(kitchenJobItems.version, body.version)))
      .returning();
    if (!updated) throw new AppError("version_conflict", "Kitchen job item was changed by another request", 409);

    const [moved] = partial ? await tx.insert(kitchenJobItems).values({
      organizationId: access.organizationId,
      kitchenJobId: current.item.kitchenJobId,
      orderItemId: current.item.orderItemId,
      quantity,
      status: body.status
    }).returning() : [updated];
    if (!moved) throw new AppError("kitchen_transition_failed", "Unable to record kitchen item status", 500);

    await writeAudit(tx, {
      ...auditInput(c, access, "UPDATE", "kitchen_job_item", id),
      metadata: { locationId: current.locationId, stationId: current.stationId, orderId: current.orderId, fromStatus: current.item.status, toStatus: body.status, quantity: moved.quantity, movedItemId: moved.id, remainderQuantity }
    });
    return { moved, remainder: partial ? updated : null };
  });

  return c.json({ data: changed.moved, remainder: changed.remainder });
}

export async function listPrintJobs(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "print.queue.manage");
  const url = new URL(c.req.url);
  const status = url.searchParams.get("status");
  const receiptLocations = await listDesignatedReceiptPrinterLocations(db, access);
  const rows = await db
    .select()
    .from(printJobs)
    .where(and(eq(printJobs.organizationId, access.organizationId), status ? eq(printJobs.status, status as never) : undefined, access.isOwner ? undefined : inArray(printJobs.locationId, access.locationIds),
      or(eq(printJobs.type, "KITCHEN"), inArray(printJobs.locationId, receiptLocations))))
    .orderBy(asc(printJobs.createdAt))
    .limit(100);
  return c.json({ data: rows });
}

export async function claimPrintJob(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "print.queue.manage");
  const id = readId(c);
  const body = await parseJsonBody(c, claimSchema);
  await requirePrintLocation(db, access, id);
  const [updated] = await db
    .update(printJobs)
    .set({ status: "CLAIMED", claimedBy: body.workerId, claimedAt: new Date(), version: sql`${printJobs.version} + 1` })
    .where(and(eq(printJobs.organizationId, access.organizationId), eq(printJobs.id, id), eq(printJobs.status, "QUEUED")))
    .returning();

  if (!updated) throw new AppError("print_job_unavailable", "Print job is not queued", 409);
  return c.json({ data: updated });
}

export async function acknowledgePrintJob(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "print.queue.manage");
  const id = readId(c);
  const body = await parseJsonBody(c, ackSchema);
  await requirePrintLocation(db, access, id);
  const [updated] = await db
    .update(printJobs)
    .set({
      status: body.success ? "ACKED" : "FAILED",
      acknowledgedAt: new Date(),
      failureMessage: body.success ? undefined : body.message,
      version: sql`${printJobs.version} + 1`
    })
    .where(and(eq(printJobs.organizationId, access.organizationId), eq(printJobs.id, id), eq(printJobs.status, "CLAIMED")))
    .returning();

  if (!updated) throw new AppError("print_job_not_claimed", "Print job must be claimed before acknowledgment", 409);
  return c.json({ data: updated });
}

export async function reprintJob(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "print.reprint");
  const id = readId(c);
  const body = await parseJsonBody(c, reprintSchema);

  const created = await db.transaction(async (tx) => {
    const [source] = await tx.select().from(printJobs).where(and(eq(printJobs.organizationId, access.organizationId), eq(printJobs.id, id))).limit(1);
    if (!source) throw new AppError("print_job_not_found", "Print job was not found", 404);
    await requireLocationAccess(tx as unknown as Database, access, source.locationId);
    if (source.type === "RECEIPT") await requireDesignatedReceiptPrinter(tx, access, source.locationId);

    const [copy] = await tx
      .insert(printJobs)
      .values({
        organizationId: access.organizationId,
        locationId: source.locationId,
        type: source.type,
        kitchenJobId: source.kitchenJobId,
        billId: source.billId,
        payload: source.payload,
        copy: true,
        reason: body.reason
      })
      .returning();

    await writeAudit(tx, auditInput(c, access, "CREATE", "print_job_reprint", copy?.id));
    return copy;
  });

  return c.json({ data: created }, 201);
}

async function listWritableStationIds(db: Database, access: OrganizationAccess): Promise<string[]> {
  if (access.isOwner) return [];
  const rows = await db.select({ id: employeeKitchenStations.stationId }).from(employeeKitchenStations)
    .innerJoin(employees, and(eq(employees.organizationId, employeeKitchenStations.organizationId),
      eq(employees.id, employeeKitchenStations.employeeId), eq(employees.userId, access.actor.userId), eq(employees.active, true)))
    .where(eq(employeeKitchenStations.organizationId, access.organizationId));
  return rows.map(({ id }) => id);
}

async function dispatchedQuantity(db: Pick<ReturnType<typeof requireDb>, "select">, organizationId: string, orderItemId: string) {
  const [row] = await db
    .select({ quantity: sql<string>`coalesce(sum(${kitchenJobItems.quantity}), 0)::text` })
    .from(kitchenJobItems)
    .where(and(eq(kitchenJobItems.organizationId, organizationId), eq(kitchenJobItems.orderItemId, orderItemId)))
    .limit(1);

  return row?.quantity ?? "0.000000";
}

async function requirePrintLocation(db: Pick<ReturnType<typeof requireDb>, "select">, access: OrganizationAccess, printJobId: string) {
  const [job] = await db.select({ locationId: printJobs.locationId, type: printJobs.type }).from(printJobs).where(and(eq(printJobs.organizationId, access.organizationId), eq(printJobs.id, printJobId))).limit(1);
  if (!job) throw new AppError("print_job_not_found", "Print job was not found", 404);
  await requireLocationAccess(db as unknown as Database, access, job.locationId);
  if (job.type === "RECEIPT") await requireDesignatedReceiptPrinter(db, access, job.locationId);
}

function readId(c: Context<AppBindings>) {
  const id = c.req.param()["id"];
  if (!id) throw new AppError("validation_failed", "Resource id is required", 400);
  return id;
}

function auditInput(
  c: Context<AppBindings>,
  access: { organizationId: string; actor: { userId: string } },
  action: "CREATE" | "UPDATE",
  entityType: string,
  entityId?: string
) {
  return {
    organizationId: access.organizationId,
    actorUserId: access.actor.userId,
    action,
    entityType,
    entityId,
    requestId: c.get("requestId")
  };
}

function requireDb(deps: AppDependencies) {
  if (!deps.db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  return deps.db;
}

async function lockAggregate(tx: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
