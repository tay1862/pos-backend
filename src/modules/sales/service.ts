import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import type { Database } from "../../db";
import {
  billItems,
  bills,
  users,
  employees,
  idempotencyKeys,
  kitchenJobItems,
  kitchenJobs,
  locations,
  orderItems,
  orders,
  payments,
  priceListItems,
  priceLists,
  productVariants,
  products,
  organizations,
  refunds,
  taxRates,
  ticketCounters,
  ticketStatus,
  tickets
} from "../../db/schema";
import { AppError } from "../../infra/errors";
import { sha256Hex } from "../../infra/crypto";
import type { AppBindings, AppDependencies } from "../../http/context";
import { parseJsonBody } from "../../http/validation";
import { writeAudit } from "../audit/service";
import { requireLocationAccess, requireOrganizationAccess, type OrganizationAccess } from "../platform/access";
import { addDecimals, compareDecimals, divideDecimal, multiplyDecimal, subtractDecimal } from "./decimal";
import { percentDiscount, prorate } from "./tenders";
import { isPositiveDecimalString } from "./decimal-input";
import { resolveVatPolicy } from "../catalog/pilot";
import { appendRegisterEntry, writableRegisterDay } from "../closing/register";
import { businessDateForTimezone } from "../../domain/business-date";

const decimalString = z.string().max(21).refine((value) => (value.split(".")[0]?.length ?? 0) <= 14 && isPositiveDecimalString(value), "Must be a positive decimal with up to 14 whole and 6 fractional digits");

const ticketLabel = z.string().trim().min(1).max(120);

const createTicketSchema = z.object({
  locationId: z.string().uuid(),
  label: ticketLabel.optional(),
  customerName: z.string().optional(),
  assignedEmployeeId: z.string().uuid().optional(),
  paymentTiming: z.enum(["PREPAY", "POSTPAY"]).optional(),
  context: z.enum(["DINE_IN", "TAKEAWAY", "RETAIL", "WHOLESALE"]).default("DINE_IN")
}).refine((ticket) => ticket.context !== "DINE_IN" || ticket.label !== undefined, {
  path: ["label"],
  message: "Enter a name for the dine-in ticket"
});

const updateTicketSchema = z.object({
  label: ticketLabel.optional(),
  customerName: z.string().optional(),
  assignedEmployeeId: z.string().uuid().optional(),
  paymentTiming: z.enum(["PREPAY", "POSTPAY"]).optional(),
  version: z.number().int().positive()
});

const addOrderItemSchema = z.object({
  variantId: z.string().uuid(),
  priceListId: z.string().uuid().optional(),
  quantity: decimalString,
  note: z.string().trim().max(500).optional(),
  modifierOptionIds: z.array(z.string().min(1).max(100)).max(30).optional()
});

const allocations = z.array(z.object({ orderItemId: z.string().uuid(), quantity: decimalString })).min(1).max(100);
const discountSchema = z.object({
  type: z.enum(["AMOUNT", "PERCENT"]),
  value: decimalString,
  reason: z.string().trim().min(1).max(500)
});
const createBillSchema = z.object({ items: allocations, discount: discountSchema.optional() });
const splitBillsSchema = z.object({ first: allocations, second: allocations }).strict();

const legacyPaymentSchema = z.object({
  method: z.enum(["CASH", "QR", "TRANSFER", "CARD", "OTHER"]),
  amount: decimalString,
  reference: z.string().trim().max(120).optional(),
  transferConfirmed: z.boolean().optional()
}).strict();
const tender = z.object({ method: z.enum(["CASH", "TRANSFER"]), amount: decimalString }).strict();
const settlementSchema = z.object({
  tenders: z.array(tender).max(2),
  transferConfirmed: z.boolean().optional()
}).strict().refine((body) => new Set(body.tenders.map((line) => line.method)).size === body.tenders.length, "Tender methods must be distinct");
const paymentSchema = z.union([settlementSchema, legacyPaymentSchema]);
const refundSchema = z.object({
  paymentId: z.string().uuid(),
  amount: decimalString,
  reason: z.string().trim().min(1).max(500)
});
const confirmedReason = z.object({
  reason: z.string().trim().min(1).max(500),
  confirmed: z.literal(true)
}).strict();

const stateChangeSchema = z.object({
  version: z.number().int().positive()
});

const listTicketsQuery = z.object({
  status: z.enum(ticketStatus.enumValues).optional(),
  locationId: z.string().uuid().optional()
});

export async function listTickets(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.view");
  const query = listTicketsQuery.safeParse(c.req.query());
  if (!query.success) throw new AppError("validation_failed", "Invalid Ticket filter", 400, query.error.issues);
  const { status, locationId } = query.data;
  if (locationId) await requireLocationAccess(db, access, locationId);
  const rows = await db
    .select()
    .from(tickets)
    .where(and(eq(tickets.organizationId, access.organizationId), status ? eq(tickets.status, status) : undefined, locationId ? eq(tickets.locationId, locationId) : undefined, access.isOwner ? undefined : inArray(tickets.locationId, access.locationIds)))
    .orderBy(desc(tickets.createdAt))
    .limit(100);

  return c.json({ data: rows });
}

export async function createTicket(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.create");
  const body = await parseJsonBody(c, createTicketSchema);
  await requireLocationAccess(db, access, body.locationId);
  const idempotency = c.req.header("Idempotency-Key")
    ? await readIdempotency(c, db, access, `ticket.create:${body.locationId}`, body)
    : undefined;
  if (idempotency?.replay) return c.json(idempotency.replay.body, idempotency.replay.status as 200);

  const created = await db.transaction(async (tx) => {
    if (idempotency) await reserveIdempotency(tx, access, idempotency);
    const [location] = await tx
      .select()
      .from(locations)
      .where(and(eq(locations.organizationId, access.organizationId), eq(locations.id, body.locationId), eq(locations.active, true)))
      .limit(1);
    if (!location) throw new AppError("location_not_found", "Location was not found or is inactive", 404);
    if (body.assignedEmployeeId) await ensureExists(tx, employees, access.organizationId, body.assignedEmployeeId, "employee_not_found");

    const businessDate = businessDateForTimezone(location.timezone);
    const [counter] = await tx
      .insert(ticketCounters)
      .values({ organizationId: access.organizationId, locationId: body.locationId, businessDate, nextSequence: 2 })
      .onConflictDoUpdate({
        target: [ticketCounters.organizationId, ticketCounters.locationId, ticketCounters.businessDate],
        set: { nextSequence: sql`${ticketCounters.nextSequence} + 1` }
      })
      .returning();

    const sequence = (counter?.nextSequence ?? 2) - 1;
    const number = `T-${businessDate.replaceAll("-", "")}-${sequence.toString().padStart(4, "0")}`;

    const [ticket] = await tx
      .insert(tickets)
      .values({
        organizationId: access.organizationId,
        locationId: body.locationId,
        number,
        label: body.label,
        customerName: body.customerName,
        assignedEmployeeId: body.assignedEmployeeId,
        paymentTiming: body.paymentTiming ?? (location.defaultPaymentTiming as "PREPAY" | "POSTPAY"),
        businessDate
      })
      .returning();

    if (!ticket) throw new AppError("ticket_create_failed", "Unable to create ticket", 500);

    const [order] = await tx
      .insert(orders)
      .values({
        organizationId: access.organizationId,
        ticketId: ticket.id,
        context: body.context
      })
      .returning();

    await writeAudit(tx, auditInput(c, access, "CREATE", "ticket", ticket.id));

    const result = { ticket, order };
    if (idempotency) await completeIdempotency(tx, access, idempotency, 201, { data: result });
    return result;
  });

  return c.json({ data: created }, 201);
}

export async function getTicket(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.view");
  const id = readId(c);
  const [ticket] = await db.select().from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, id))).limit(1);
  if (!ticket) throw new AppError("ticket_not_found", "Ticket was not found", 404);
  await requireLocationAccess(db, access, ticket.locationId);

  const [order] = await db.select().from(orders).where(and(eq(orders.organizationId, access.organizationId), eq(orders.ticketId, id))).limit(1);
  const items = order ? await db.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.orderId, order.id))).orderBy(asc(orderItems.createdAt)) : [];
  const ticketBills = await db.select({
    bill: bills,
    settled: sql<boolean>`exists (select 1 from supson_receipt_snapshots s where s.organization_id="bills"."organization_id" and s.bill_id="bills"."id") or
      ("bills"."status"='ISSUED' and "bills"."total">0 and "bills"."total" <= (select coalesce(sum(p.amount),0) from payments p where p.organization_id="bills"."organization_id" and p.bill_id="bills"."id"))`,
    refunded: sql<boolean>`exists (select 1 from refunds r join payments p on p.organization_id=r.organization_id and p.id=r.payment_id
      where p.organization_id="bills"."organization_id" and p.bill_id="bills"."id")`
  }).from(bills).where(and(eq(bills.organizationId, access.organizationId), eq(bills.ticketId, id))).orderBy(asc(bills.createdAt));

  return c.json({ data: { ticket, order, items, bills: ticketBills.map(({ bill, settled, refunded }) => ({ ...bill, settled, refunded })) } });
}

export async function updateTicket(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.update");
  const id = readId(c);
  const body = await parseJsonBody(c, updateTicketSchema);
  const [ticket] = await db.select({ locationId: tickets.locationId, label: tickets.label }).from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, id), eq(tickets.status, "OPEN"))).limit(1);
  if (!ticket) throw new AppError("ticket_not_found", "Open ticket was not found", 404);
  await requireLocationAccess(db, access, ticket.locationId);

  if (body.assignedEmployeeId) await ensureExists(db, employees, access.organizationId, body.assignedEmployeeId, "employee_not_found");

  const [updated] = await db
    .update(tickets)
    .set({
      label: body.label,
      customerName: body.customerName,
      assignedEmployeeId: body.assignedEmployeeId,
      paymentTiming: body.paymentTiming,
      version: sql`${tickets.version} + 1`
    })
    .where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, id), eq(tickets.version, body.version), eq(tickets.status, "OPEN")))
    .returning();

  if (!updated) throw new AppError("version_conflict", "Ticket was changed or is no longer open", 409);
  await writeAudit(db, {
    ...auditInput(c, access, "UPDATE", "ticket", id),
    metadata: { locationId: ticket.locationId, ...(ticket.label !== updated.label ? { previousLabel: ticket.label, label: updated.label } : {}) }
  });
  return c.json({ data: updated });
}

export async function addOrderItem(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.update");
  const orderId = readId(c);
  const body = await parseJsonBody(c, addOrderItemSchema);
  await requireOrderLocation(db, access, orderId);
  const idempotency = c.req.header("Idempotency-Key")
    ? await readIdempotency(c, db, access, `order.item.create:${orderId}`, body)
    : undefined;
  if (idempotency?.replay) return c.json(idempotency.replay.body, idempotency.replay.status as 200);

  const created = await db.transaction(async (tx) => {
    if (idempotency) await reserveIdempotency(tx, access, idempotency);
    const [order] = await tx.select().from(orders).where(and(eq(orders.organizationId, access.organizationId), eq(orders.id, orderId), eq(orders.status, "OPEN"))).limit(1);
    if (!order) throw new AppError("order_not_found", "Open order was not found", 404);
    await lockAggregate(tx, `ticket:${access.organizationId}:${order.ticketId}`);
    const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, order.ticketId), eq(tickets.status, "OPEN"))).limit(1);
    if (!ticket) throw new AppError("ticket_not_found", "Open ticket was not found", 404);
    await requireLocationAccess(tx as unknown as Database, access, ticket.locationId);
    const [organization] = await tx.select({ baseCurrency: organizations.baseCurrency, taxEnabled: organizations.taxEnabled }).from(organizations).where(eq(organizations.id, access.organizationId)).limit(1);
    if (!organization) throw new AppError("organization_not_found", "Organization was not found", 404);

    const [variantRow] = await tx
      .select({
        variant: productVariants,
        product: products
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(eq(productVariants.organizationId, access.organizationId), eq(productVariants.id, body.variantId), eq(productVariants.active, true), eq(products.active, true)))
      .limit(1);

    if (!variantRow) throw new AppError("variant_not_found", "Variant was not found", 404);
    if (variantRow.product.soldOut) throw new AppError("product_sold_out", "This menu item is sold out", 409);
    const selectedModifierIds = body.modifierOptionIds ?? [];
    const modifierSelection = variantRow.product.modifiers.filter((modifier) => selectedModifierIds.includes(modifier.id));
    if (modifierSelection.length !== selectedModifierIds.length) {
      throw new AppError("invalid_modifiers", "Choose each modifier once from this menu item", 400);
    }

    if (body.priceListId && (order.context === "DINE_IN" || order.context === "TAKEAWAY")) {
      throw new AppError("restaurant_price_list_fixed", "Restaurant orders always use the default menu prices", 400);
    }
    let selectedPriceListId = body.priceListId;
    if (!selectedPriceListId) {
      const [defaultPriceList] = await tx
        .select()
        .from(priceLists)
        .where(and(eq(priceLists.organizationId, access.organizationId), eq(priceLists.default, true), eq(priceLists.active, true)))
        .orderBy(asc(priceLists.createdAt), asc(priceLists.id))
        .limit(1);
      selectedPriceListId = defaultPriceList?.id;
    }

    if (!selectedPriceListId) throw new AppError("price_list_not_found", "Default price list was not found", 404);
    const [selectedPriceList] = await tx.select().from(priceLists).where(and(eq(priceLists.organizationId, access.organizationId), eq(priceLists.id, selectedPriceListId), eq(priceLists.active, true))).limit(1);
    if (!selectedPriceList) throw new AppError("price_list_not_found", "Price list was not found or inactive", 404);
    if (selectedPriceList.currency !== organization.baseCurrency) throw new AppError("currency_mismatch", "Price list currency must match the organization base currency", 400);

    const [price] = await tx
      .select()
      .from(priceListItems)
      .where(and(eq(priceListItems.organizationId, access.organizationId), eq(priceListItems.priceListId, selectedPriceListId), eq(priceListItems.variantId, body.variantId), eq(priceListItems.active, true)))
      .limit(1);

    if (!price) throw new AppError("price_not_found", "Active price was not found for this variant", 404);

    const [tax] = price.taxRateId ? await tx.select().from(taxRates).where(and(eq(taxRates.organizationId, access.organizationId), eq(taxRates.id, price.taxRateId), eq(taxRates.active, true))).limit(1) : [];

    const vatPolicy = await resolveVatPolicy(tx as unknown as Database, access.organizationId, ticket.businessDate);
    const configuredVat = vatPolicy.mode === "INCLUSIVE" || vatPolicy.mode === "EXCLUSIVE";
    const taxEligible = variantRow.product.taxable;
    const snapshotRate = !taxEligible || vatPolicy.mode === "NOT_REGISTERED" ? "0"
      : configuredVat ? vatPolicy.rate ?? "0"
      : organization.taxEnabled ? tax?.rate ?? "0" : "0";
    const inclusiveSnapshot = taxEligible && (configuredVat
      ? vatPolicy.mode === "INCLUSIVE"
      : vatPolicy.mode === "PENDING" && organization.taxEnabled && (tax?.includedInPrice ?? false));

    const [item] = await tx
      .insert(orderItems)
      .values({
        organizationId: access.organizationId,
        orderId,
        productId: variantRow.product.id,
        variantId: body.variantId,
        quantity: body.quantity,
        unitPrice: addDecimals([price.price, ...modifierSelection.map((modifier) => modifier.price)]),
        note: body.note || null,
        modifiers: modifierSelection,
        currency: organization.baseCurrency,
        productNameSnapshot: variantRow.product.name,
        variantNameSnapshot: variantRow.variant.name,
        taxRateId: price.taxRateId,
        taxRateSnapshot: snapshotRate,
        taxIncludedInPriceSnapshot: inclusiveSnapshot
      })
      .returning();

    await writeAudit(tx, auditInput(c, access, "CREATE", "order_item", item?.id));
    if (idempotency) await completeIdempotency(tx, access, idempotency, 201, { data: item });
    return item;
  });

  return c.json({ data: created }, 201);
}

type WriteTx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Allocation = z.infer<typeof allocations>;
type Discount = z.infer<typeof discountSchema>;

export async function createBill(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const orderId = readId(c);
  const body = await parseJsonBody(c, createBillSchema);
  await requireOrderLocation(db, access, orderId);
  const idempotency = await readIdempotency(c, db, access, `bill.create:${orderId}`, body);
  if (idempotency.replay) return c.json(idempotency.replay.body, idempotency.replay.status as 200);
  const created = await db.transaction(async (tx) => {
    await reserveIdempotency(tx, access, idempotency);
    const order = await lockOpenOrder(tx, access, orderId);
    const bill = await allocateBill(c, tx, access, order, body.items, body.discount);
    await completeIdempotency(tx, access, idempotency, 201, { data: bill });
    return bill;
  });
  return c.json({ data: created }, 201);
}

export async function splitBills(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const orderId = readId(c);
  const body = await parseJsonBody(c, splitBillsSchema);
  await requireOrderLocation(db, access, orderId);
  const idempotency = await readIdempotency(c, db, access, `bill.split:${orderId}`, body);
  if (idempotency.replay) return c.json(idempotency.replay.body, idempotency.replay.status as 200);
  const created = await db.transaction(async (tx) => {
    await reserveIdempotency(tx, access, idempotency);
    const order = await lockOpenOrder(tx, access, orderId);
    const before = await tx.select({ id: bills.id }).from(bills).where(and(eq(bills.organizationId, access.organizationId), eq(bills.ticketId, order.ticketId), ne(bills.status, "VOIDED"))).limit(1);
    if (before.length) throw new AppError("ticket_already_billed", "Void unpaid existing bills before splitting this ticket", 409);
    const first = await allocateBill(c, tx, access, order, body.first);
    const second = await allocateBill(c, tx, access, order, body.second);
    const items = await tx.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.orderId, orderId), eq(orderItems.active, true)));
    for (const item of items) {
      if (compareDecimals(item.quantity, await allocatedQuantity(tx, access.organizationId, item.id)) !== 0) {
        throw new AppError("split_incomplete", "A two-bill split must allocate all active portions", 409);
      }
    }
    const result = [first, second];
    await completeIdempotency(tx, access, idempotency, 201, { data: result });
    return result;
  });
  return c.json({ data: created }, 201);
}

async function lockOpenOrder(tx: WriteTx, access: OrganizationAccess, orderId: string) {
  const [order] = await tx.select().from(orders).where(and(eq(orders.organizationId, access.organizationId), eq(orders.id, orderId), eq(orders.status, "OPEN"))).limit(1);
  if (!order) throw new AppError("order_not_found", "Open order was not found", 404);
  await lockAggregate(tx, `ticket:${access.organizationId}:${order.ticketId}`);
  await lockAggregate(tx, `order:${access.organizationId}:${order.id}`);
  const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, order.ticketId), eq(tickets.status, "OPEN"))).limit(1);
  if (!ticket) throw new AppError("ticket_not_found", "Open ticket was not found", 404);
  await requireLocationAccess(tx as unknown as Database, access, ticket.locationId);
  return order;
}

async function allocateBill(c: Context<AppBindings>, tx: WriteTx, access: OrganizationAccess, order: typeof orders.$inferSelect, allocations: Allocation, discount?: Discount) {
  if (new Set(allocations.map((line) => line.orderItemId)).size !== allocations.length) {
    throw new AppError("duplicate_bill_items", "An order item may appear only once per bill", 400);
  }
  const [organization] = await tx.select({ baseCurrency: organizations.baseCurrency }).from(organizations).where(eq(organizations.id, access.organizationId)).limit(1);
  if (!organization) throw new AppError("organization_not_found", "Organization was not found", 404);
  const existing = await tx.select({ id: bills.id }).from(bills).where(and(eq(bills.organizationId, access.organizationId), eq(bills.ticketId, order.ticketId)));
  const billNumber = `B-${(existing.length + 1).toString().padStart(4, "0")}`;
  const lines = [];
  for (const allocation of allocations) {
    const [item] = await tx.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.id, allocation.orderItemId), eq(orderItems.orderId, order.id), eq(orderItems.active, true))).limit(1);
    if (!item) throw new AppError("order_item_not_found", "Order item was not found", 404);
    const remaining = subtractDecimal(item.quantity, await allocatedQuantity(tx, access.organizationId, item.id));
    if (compareDecimals(allocation.quantity, remaining) > 0) throw new AppError("quantity_overallocated", "Bill quantity exceeds remaining order item quantity", 409);
    lines.push({ item, quantity: allocation.quantity, gross: multiplyDecimal(item.unitPrice, allocation.quantity) });
  }
  const grossTotal = addDecimals(lines.map((line) => line.gross));
  if (discount?.type === "PERCENT" && compareDecimals(discount.value, "100") > 0) {
    throw new AppError("invalid_discount", "Percentage discount may not exceed 100 percent", 400);
  }
  const discountTotal = !discount ? "0.000000" : discount.type === "AMOUNT" ? discount.value : percentDiscount(grossTotal, discount.value);
  if (compareDecimals(discountTotal, grossTotal) > 0) throw new AppError("invalid_discount", "Discount cannot exceed bill amount", 400);
  let remainingGross = grossTotal;
  let remainingDiscount = discountTotal;
  const billItemValues = lines.map(({ item, quantity, gross }, index) => {
    const share = compareDecimals(remainingGross, "0") <= 0 ? "0.000000"
      : index === lines.length - 1 ? remainingDiscount
      : compareDecimals(gross, "0") === 0 ? "0.000000"
      : prorate(remainingDiscount, gross, remainingGross);
    remainingGross = subtractDecimal(remainingGross, gross);
    remainingDiscount = subtractDecimal(remainingDiscount, share);
    const adjusted = subtractDecimal(gross, share);
    const tax = item.taxIncludedInPriceSnapshot
      ? subtractDecimal(adjusted, divideDecimal(adjusted, addDecimals(["1", item.taxRateSnapshot])))
      : multiplyDecimal(adjusted, item.taxRateSnapshot);
    const subtotal = item.taxIncludedInPriceSnapshot ? subtractDecimal(adjusted, tax) : adjusted;
    return {
      organizationId: access.organizationId, orderItemId: item.id, quantity, unitPrice: item.unitPrice,
      discountTotal: share, subtotal, taxTotal: tax, total: addDecimals([subtotal, tax])
    };
  });
  const subtotal = addDecimals(billItemValues.map((line) => line.subtotal));
  const taxTotal = addDecimals(billItemValues.map((line) => line.taxTotal));
  const [bill] = await tx.insert(bills).values({
    organizationId: access.organizationId, orderId: order.id, ticketId: order.ticketId, number: billNumber,
    currency: organization.baseCurrency, subtotal, discountTotal, taxTotal, total: addDecimals([subtotal, taxTotal])
  }).returning();
  if (!bill) throw new AppError("bill_create_failed", "Unable to create bill", 500);
  await tx.insert(billItems).values(billItemValues.map((value) => ({ ...value, billId: bill.id })));
  await writeAudit(tx, { ...auditInput(c, access, "CREATE", "bill", bill.id), metadata: discount ? { discountTotal, discountReason: discount.reason } : {} });
  return bill;
}



export async function cancelOrderItem(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "kitchen.cancel");
  const orderId = readId(c);
  const itemId = c.req.param("itemId");
  if (!itemId || !z.string().uuid().safeParse(itemId).success) throw new AppError("validation_failed", "Invalid item ID", 400);
  const body = await parseJsonBody(c, confirmedReason);
  const result = await db.transaction(async (tx) => {
    await lockOpenOrder(tx, access, orderId);
    const [item] = await tx.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.orderId, orderId), eq(orderItems.id, itemId), eq(orderItems.active, true))).limit(1);
    if (!item) throw new AppError("order_item_not_found", "Active item was not found", 404);
    if (compareDecimals(await allocatedQuantity(tx, access.organizationId, itemId), "0") > 0) throw new AppError("item_already_billed", "Cannot cancel a billed item", 409);
    const [served] = await tx.select({ id: kitchenJobItems.id }).from(kitchenJobItems)
      .where(and(eq(kitchenJobItems.organizationId, access.organizationId), eq(kitchenJobItems.orderItemId, itemId), eq(kitchenJobItems.status, "SERVED"))).limit(1);
    if (served) throw new AppError("item_already_served", "Cannot cancel a served portion", 409);
    await tx.update(kitchenJobItems).set({ status: "CANCELLED", version: sql`${kitchenJobItems.version} + 1`, updatedAt: new Date() }).where(and(eq(kitchenJobItems.organizationId, access.organizationId), eq(kitchenJobItems.orderItemId, itemId), inArray(kitchenJobItems.status, ["QUEUED", "PREPARING", "READY"])));
    const [updated] = await tx.update(orderItems).set({ active: false, version: sql`${orderItems.version} + 1`, updatedAt: new Date() }).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.id, itemId))).returning();
    await writeAudit(tx, { ...auditInput(c, access, "UPDATE", "order_item", itemId), metadata: { action: "cancel", reason: body.reason, orderId } });
    return updated;
  });
  return c.json({ data: result });
}

export async function issueBill(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const id = readId(c);
  const updated = await db.transaction(async (tx) => {
    const { ticket } = await lockBillAndTicket(tx, access, id);
    if (ticket.status !== "OPEN") throw new AppError("ticket_not_open", "Ticket is not open", 409);
    const [result] = await tx.update(bills).set({ status: "ISSUED", issuedAt: new Date(), version: sql`${bills.version} + 1` }).where(and(eq(bills.organizationId, access.organizationId), eq(bills.id, id), eq(bills.status, "DRAFT"))).returning();
    return result;
  });

  if (!updated) throw new AppError("bill_not_issuable", "Bill is not in draft status", 409);
  await writeAudit(db, auditInput(c, access, "UPDATE", "bill", id));
  return c.json({ data: updated });
}

export async function voidBill(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "bills.void");
  const id = readId(c);
  const updated = await db.transaction(async (tx) => {
    const { ticket } = await lockBillAndTicket(tx, access, id);
    if (ticket.status !== "OPEN") throw new AppError("ticket_not_open", "Ticket is not open", 409);
    const paid = await capturedAmount(tx, access.organizationId, id);
    if (compareDecimals(paid, "0.000000") > 0 || await billHasReceipt(tx, access.organizationId, id)) {
      throw new AppError("bill_has_payments", "Settled bills cannot be voided", 409);
    }
    const [result] = await tx.update(bills).set({ status: "VOIDED", voidedAt: new Date(), version: sql`${bills.version} + 1` }).where(and(eq(bills.organizationId, access.organizationId), eq(bills.id, id), ne(bills.status, "VOIDED"))).returning();
    return result;
  });

  if (!updated) throw new AppError("bill_not_found", "Bill was not found", 404);
  await writeAudit(db, auditInput(c, access, "UPDATE", "bill", id));
  return c.json({ data: updated });
}

export async function createPayment(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const billId = readId(c);
  const body = await parseJsonBody(c, paymentSchema);
  await requireBillLocation(db, access, billId);
  const idempotency = await readIdempotency(c, db, access, `payment.create:${billId}`, body);
  if (idempotency.replay) return c.json(idempotency.replay.body, idempotency.replay.status as 200);

  const result = await db.transaction(async (tx) => {
    await reserveIdempotency(tx, access, idempotency);
    const { bill, ticket, location } = await lockBillAndTicket(tx, access, billId);
    if (bill.status !== "ISSUED" || ticket.status !== "OPEN") throw new AppError("bill_not_payable", "Only an issued bill on an open ticket can be paid", 409);
    const scope = { organizationId: access.organizationId, locationId: ticket.locationId };
    const businessDate = await writableRegisterDay(tx, scope, location.timezone);
    if (deps.config.NODE_ENV === "production" && (await resolveVatPolicy(tx, access.organizationId, businessDate)).mode === "PENDING") {
      throw new AppError("vat_pending", "The owner must confirm VAT settings before accepting live payments", 409);
    }
    const [previous] = await tx.execute<{ billId: string }>(sql`select bill_id as "billId" from supson_receipt_snapshots where organization_id=${access.organizationId} and bill_id=${billId}`);
    if (previous) throw new AppError("bill_already_settled", "This bill is already settled", 409);

    const modern = "tenders" in body;
    const lines = modern ? body.tenders : [{ method: body.method, amount: body.amount, reference: body.reference }];
    if (lines.some((line) => line.method !== "CASH" && line.method !== "TRANSFER")) throw new AppError("unsupported_tender", "Use cash, transfer or both", 400);
    if (lines.some((line) => line.method === "TRANSFER") && body.transferConfirmed !== true) {
      throw new AppError("transfer_not_confirmed", "Confirm that the bank transfer arrived before settling", 400);
    }
    const prior = await capturedAmount(tx, access.organizationId, billId);
    if (compareDecimals(prior, "0") > 0 && compareDecimals(prior, bill.total) >= 0) throw new AppError("bill_already_settled", "This bill is already settled", 409);
    const remaining = subtractDecimal(bill.total, prior);
    const amount = addDecimals(lines.map((line) => line.amount));
    if (compareDecimals(amount, remaining) !== 0) {
      throw new AppError("payment_total_mismatch", "The tender amounts must add up to the remaining balance", 409);
    }
    const captured = lines.length === 0 ? [] : await tx.insert(payments).values(lines.map((line) => ({
      organizationId: access.organizationId,
      billId,
      method: line.method,
      amount: line.amount,
      currency: bill.currency,
      reference: "reference" in line && typeof line.reference === "string" ? line.reference : null,
      confirmedByUserId: access.actor.userId
    }))).returning();
    for (const line of captured) await writeAudit(tx, auditInput(c, access, "CREATE", "payment", line.id));
    const newReceipt = await buildReceipt(tx, access, bill, ticket, location, businessDate);
    await tx.execute(sql`
      insert into supson_receipt_snapshots (bill_id,organization_id,location_id,business_date,snapshot)
      values (${billId},${scope.organizationId},${scope.locationId},${businessDate},${JSON.stringify(newReceipt)}::jsonb)
    `);
    await appendRegisterEntry(tx, scope, businessDate, "PAYMENT", access.actor.userId, {
      referenceId: billId, amount,
      payload: { tenders: lines.map(({ method, amount: lineAmount }) => ({ method, amount: lineAmount })) }
    });
    const data = modern ? { payments: captured, receipt: newReceipt } : captured[0];
    await completeIdempotency(tx, access, idempotency, 201, { data });
    return data;
  });
  return c.json({ data: result }, 201);
}

export async function refundBill(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "refunds.create");
  const billId = readId(c);
  const body = await parseJsonBody(c, confirmedReason);
  const result = await postFullRefund(c, db, access, billId, body.reason);
  if ("replay" in result) return c.json(result.replay.body, result.replay.status as 200);
  return c.json({ data: result.data }, 201);
}

export async function createRefund(c: Context<AppBindings>, deps: AppDependencies) {
  // Preserve the old endpoint for callers refunding one completely paid, single-tender bill.
  // Do not expose a second path for partial refunds or individual mixed-tender lines.
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "refunds.create");
  const body = await parseJsonBody(c, refundSchema);
  const [payment] = await db.select({ billId: payments.billId }).from(payments).where(and(eq(payments.organizationId, access.organizationId), eq(payments.id, body.paymentId))).limit(1);
  if (!payment) throw new AppError("payment_not_found", "Payment was not found", 404);
  const result = await postFullRefund(c, db, access, payment.billId, body.reason, body);
  if ("replay" in result) return c.json(result.replay.body, result.replay.status as 200);
  return c.json({ data: result.data }, 201);
}

async function postFullRefund(c: Context<AppBindings>, db: Database, access: OrganizationAccess, billId: string, reason: string, legacy?: { paymentId: string; amount: string }) {
  await requireBillLocation(db, access, billId);
  const idempotency = await readIdempotency(c, db, access, `refund.full:${billId}`, { reason, legacy });
  if (idempotency.replay) return { replay: idempotency.replay } as const;
  return db.transaction(async (tx) => {
    await reserveIdempotency(tx, access, idempotency);
    const { bill, ticket, location } = await lockBillAndTicket(tx, access, billId);
    const captured = await tx.select().from(payments).where(and(eq(payments.organizationId, access.organizationId), eq(payments.billId, billId)));
    if (legacy && (captured.length !== 1 || captured[0]?.id !== legacy.paymentId || compareDecimals(legacy.amount, bill.total) !== 0)) {
      throw new AppError("full_refund_required", "Only a complete bill refund is supported", 409);
    }
    if (bill.status !== "ISSUED" || !captured.length || compareDecimals(addDecimals(captured.map((line) => line.amount)), bill.total) !== 0) {
      throw new AppError("bill_not_refundable", "Only a fully paid bill can be refunded", 409);
    }
    for (const line of captured) {
      if (compareDecimals(await refundedAmount(tx, access.organizationId, line.id), "0") > 0) {
        throw new AppError("bill_already_refunded", "A refund has already been recorded for this bill", 409);
      }
    }
    const scope = { organizationId: access.organizationId, locationId: ticket.locationId };
    const businessDate = await writableRegisterDay(tx, scope, location.timezone);
    const returned = await tx.insert(refunds).values(captured.map((payment) => ({
      organizationId: access.organizationId,
      paymentId: payment.id,
      amount: payment.amount,
      currency: payment.currency,
      reason,
      createdByUserId: access.actor.userId
    }))).returning();
    for (const line of returned) await writeAudit(tx, { ...auditInput(c, access, "CREATE", "refund", line.id), metadata: { billId, reason } });
    await appendRegisterEntry(tx, scope, businessDate, "REFUND", access.actor.userId, {
      amount: bill.total, referenceId: bill.id, reason,
      payload: { tenders: captured.map(({ method, amount }) => ({ method, amount })), refundIds: returned.map(({ id }) => id) }
    });
    const data = legacy ? returned[0] : { billId, refunds: returned };
    await completeIdempotency(tx, access, idempotency, 201, { data });
    return { data } as const;
  });
}

async function lockBillAndTicket(tx: WriteTx, access: OrganizationAccess, billId: string) {
  const whereBill = and(eq(bills.organizationId, access.organizationId), eq(bills.id, billId));
  const [before] = await tx.select({ ticketId: bills.ticketId }).from(bills).where(whereBill).limit(1);
  if (!before) throw new AppError("bill_not_found", "Bill was not found", 404);
  await lockAggregate(tx, `ticket:${access.organizationId}:${before.ticketId}`);
  await lockAggregate(tx, `bill:${access.organizationId}:${billId}`);
  const [bill] = await tx.select().from(bills).where(whereBill).limit(1);
  const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, before.ticketId))).limit(1);
  if (!bill || !ticket) throw new AppError("bill_not_found", "Bill was not found", 404);
  await requireLocationAccess(tx as unknown as Database, access, ticket.locationId);
  const [location] = await tx.select().from(locations).where(and(eq(locations.organizationId, access.organizationId), eq(locations.id, ticket.locationId))).limit(1);
  if (!location) throw new AppError("location_not_found", "Branch was not found", 404);
  return { bill, ticket, location };
}

type ReceiptSnapshotRow = { snapshot: Record<string, unknown>; refunded: boolean };
const receiptRefundedSql = sql`exists (select 1 from refunds r join payments p on p.organization_id=r.organization_id and p.id=r.payment_id where p.organization_id=s.organization_id and p.bill_id=s.bill_id)`;

export async function getReceipt(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const billId = readId(c);
  await requireBillLocation(db, access, billId);
  const [existing] = await db.execute<ReceiptSnapshotRow>(sql`select s.snapshot, ${receiptRefundedSql} as refunded from supson_receipt_snapshots s where s.organization_id=${access.organizationId} and s.bill_id=${billId}`);
  if (!existing) throw new AppError("receipt_not_found", "This bill has no committed pilot receipt", 404);
  return c.json({ data: { ...existing.snapshot, refunded: existing.refunded } });
}

export async function listReceipts(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "payments.create");
  const locationId = readId(c);
  await requireLocationAccess(db, access, locationId);
  const [location] = await db.select({ timezone: locations.timezone }).from(locations).where(and(eq(locations.organizationId, access.organizationId), eq(locations.id, locationId))).limit(1);
  if (!location) throw new AppError("location_not_found", "Branch was not found", 404);
  const date = c.req.query("businessDate") || businessDateForTimezone(location.timezone);
  if (!z.string().date().safeParse(date).success) throw new AppError("invalid_date", "Expected YYYY-MM-DD", 400);
  const rows = await db.execute<ReceiptSnapshotRow>(sql`select s.snapshot, ${receiptRefundedSql} as refunded from supson_receipt_snapshots s where s.organization_id=${access.organizationId} and s.location_id=${locationId} and s.business_date=${date} order by s.created_at desc, s.bill_id`);
  return c.json({ data: rows.map(({ snapshot, refunded }) => ({ ...snapshot, refunded })) });
}

async function buildReceipt(tx: WriteTx, access: OrganizationAccess, bill: typeof bills.$inferSelect, ticket: typeof tickets.$inferSelect, location: typeof locations.$inferSelect, businessDate: string) {
  const [organization] = await tx.select({ name: organizations.name, phone: organizations.receiptPhone, logoUrl: organizations.receiptLogoUrl })
    .from(organizations).where(eq(organizations.id, access.organizationId)).limit(1);
  const [operator] = await tx.select({ name: users.name }).from(users).where(eq(users.id, access.actor.userId)).limit(1);
  const items = await tx.select({
    name: orderItems.productNameSnapshot, variant: orderItems.variantNameSnapshot,
    note: orderItems.note, modifiers: orderItems.modifiers,
    productId: orderItems.productId, quantity: billItems.quantity,
    unitPrice: billItems.unitPrice, subtotal: billItems.subtotal, taxTotal: billItems.taxTotal,
    discountTotal: billItems.discountTotal, total: billItems.total
  }).from(billItems).innerJoin(orderItems, and(eq(orderItems.id, billItems.orderItemId), eq(orderItems.organizationId, billItems.organizationId)))
    .where(and(eq(billItems.organizationId, access.organizationId), eq(billItems.billId, bill.id))).orderBy(asc(orderItems.createdAt), asc(billItems.id));
  const tenders = await tx.select({ method: payments.method, amount: payments.amount }).from(payments)
    .where(and(eq(payments.organizationId, access.organizationId), eq(payments.billId, bill.id))).orderBy(asc(payments.method), asc(payments.id));
  return {
    billId: bill.id, billNumber: bill.number, ticketId: ticket.id, ticketNumber: ticket.number,
    ticketLabel: ticket.label, organizationName: organization?.name ?? "",
    organizationPhone: organization?.phone ?? null, logoUrl: organization?.logoUrl ?? null,
    locationName: location.name, receivedBy: operator?.name ?? "", paidAt: new Date().toISOString(), businessDate,
    currency: bill.currency, subtotal: bill.subtotal, taxTotal: bill.taxTotal, discountTotal: bill.discountTotal,
    total: bill.total, items, tenders
  };
}

export async function closeTicket(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.close");
  const id = readId(c);
  const body = await parseJsonBody(c, stateChangeSchema);

  const updated = await db.transaction(async (tx) => {
    await lockAggregate(tx, `ticket:${access.organizationId}:${id}`);
    const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, id), eq(tickets.version, body.version), eq(tickets.status, "OPEN"))).limit(1);
    if (!ticket) throw new AppError("version_conflict", "Ticket was changed or is no longer open", 409);
    await requireLocationAccess(tx as unknown as Database, access, ticket.locationId);

    const [draftBill] = await tx.select({ id: bills.id }).from(bills)
      .where(and(eq(bills.organizationId, access.organizationId), eq(bills.ticketId, id), eq(bills.status, "DRAFT"))).limit(1);
    if (draftBill) throw new AppError("ticket_has_draft_bills", "Issue and settle draft bills before closing the ticket", 409);

    const openDue = await ticketOutstanding(tx, access.organizationId, id);
    if (compareDecimals(openDue, "0.000000") > 0) throw new AppError("ticket_has_due", "Ticket still has unpaid issued bills", 409);
    const waivedBills = await tx.select({ id: bills.id }).from(bills)
      .where(and(eq(bills.organizationId, access.organizationId), eq(bills.ticketId, id), eq(bills.status, "ISSUED"), eq(bills.total, "0")));
    for (const bill of waivedBills) {
      if (!await billHasReceipt(tx, access.organizationId, bill.id)) throw new AppError("ticket_has_due", "Record the zero-total settlement before closing", 409);
    }
    const [order] = await tx.select().from(orders).where(and(eq(orders.organizationId, access.organizationId), eq(orders.ticketId, id))).limit(1);
    if (!order) throw new AppError("order_not_found", "Ticket order was not found", 404);
    const activeItems = await tx.select().from(orderItems).where(and(eq(orderItems.organizationId, access.organizationId), eq(orderItems.orderId, order.id), eq(orderItems.active, true)));
    for (const item of activeItems) {
      const allocated = await allocatedQuantity(tx, access.organizationId, item.id);
      if (compareDecimals(subtractDecimal(item.quantity, allocated), "0.000000") > 0) throw new AppError("ticket_has_unbilled_items", "Ticket still has unbilled items", 409);
    }
    const [activeKitchen] = await tx.select({ id: kitchenJobItems.id }).from(kitchenJobItems).innerJoin(kitchenJobs, eq(kitchenJobs.id, kitchenJobItems.kitchenJobId)).where(and(eq(kitchenJobItems.organizationId, access.organizationId), eq(kitchenJobs.ticketId, id), inArray(kitchenJobItems.status, ["QUEUED", "PREPARING", "READY"]))).limit(1);
    if (activeKitchen) throw new AppError("ticket_has_active_kitchen_jobs", "Ticket has kitchen work that is not complete", 409);
    const [result] = await tx.update(tickets).set({ status: "CLOSED", closedAt: new Date(), version: sql`${tickets.version} + 1` }).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, id), eq(tickets.version, body.version))).returning();
    if (!result) throw new AppError("version_conflict", "Ticket was changed or is no longer open", 409);
    await writeAudit(tx, auditInput(c, access, "UPDATE", "ticket", id));
    return result;
  });
  return c.json({ data: updated });
}

export async function cancelTicket(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "tickets.cancel");
  const id = readId(c);
  const body = await parseJsonBody(c, stateChangeSchema);
  const updated = await db.transaction(async (tx) => {
    await lockAggregate(tx, `ticket:${access.organizationId}:${id}`);
    await requireTicketLocation(tx, access, id);
    const paid = await ticketPaidAmount(tx, access.organizationId, id);
    const [settled] = await tx.execute<{ id: string }>(sql`
      select s.bill_id as id from supson_receipt_snapshots s join bills b
        on b.organization_id=s.organization_id and b.id=s.bill_id
      where s.organization_id=${access.organizationId} and b.ticket_id=${id} limit 1
    `);
    if (settled || compareDecimals(paid, "0.000000") > 0) throw new AppError("ticket_has_payments", "Ticket has settled bills and cannot be cancelled", 409);
    const [activeKitchen] = await tx.select({ id: kitchenJobItems.id }).from(kitchenJobItems).innerJoin(kitchenJobs, eq(kitchenJobs.id, kitchenJobItems.kitchenJobId)).where(and(eq(kitchenJobItems.organizationId, access.organizationId), eq(kitchenJobs.ticketId, id), inArray(kitchenJobItems.status, ["QUEUED", "PREPARING", "READY"]))).limit(1);
    if (activeKitchen) throw new AppError("ticket_has_active_kitchen_jobs", "Ticket has kitchen work that is not complete", 409);
    const [result] = await tx.update(tickets).set({ status: "CANCELLED", cancelledAt: new Date(), version: sql`${tickets.version} + 1` }).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, id), eq(tickets.version, body.version), eq(tickets.status, "OPEN"))).returning();
    if (!result) throw new AppError("version_conflict", "Ticket was changed or is no longer open", 409);
    await writeAudit(tx, auditInput(c, access, "UPDATE", "ticket", id));
    return result;
  });
  return c.json({ data: updated });
}

async function allocatedQuantity(db: Pick<ReturnType<typeof requireDb>, "select">, organizationId: string, orderItemId: string) {
  const [row] = await db
    .select({ quantity: sql<string>`coalesce(sum(${billItems.quantity}), 0)::text` })
    .from(billItems)
    .innerJoin(bills, eq(bills.id, billItems.billId))
    .where(and(eq(billItems.organizationId, organizationId), eq(billItems.orderItemId, orderItemId), ne(bills.status, "VOIDED")))
    .limit(1);

  return row?.quantity ?? "0.000000";
}

async function billHasReceipt(db: Pick<Database, "execute">, organizationId: string, billId: string) {
  const [receipt] = await db.execute<{ present: number }>(sql`
    select 1 as present from supson_receipt_snapshots where organization_id=${organizationId} and bill_id=${billId}`);
  return Boolean(receipt);
}

async function capturedAmount(db: Pick<ReturnType<typeof requireDb>, "select">, organizationId: string, billId: string) {
  const [paymentRow] = await db
    .select({ amount: sql<string>`coalesce(sum(${payments.amount}), 0)::text` })
    .from(payments)
    .where(and(eq(payments.organizationId, organizationId), eq(payments.billId, billId)))
    .limit(1);
  return paymentRow?.amount ?? "0.000000";
}

async function refundedAmount(db: Pick<ReturnType<typeof requireDb>, "select">, organizationId: string, paymentId: string) {
  const [row] = await db
    .select({ amount: sql<string>`coalesce(sum(${refunds.amount}), 0)::text` })
    .from(refunds)
    .where(and(eq(refunds.organizationId, organizationId), eq(refunds.paymentId, paymentId)))
    .limit(1);

  return row?.amount ?? "0.000000";
}

export async function readIdempotency(
  c: Context<AppBindings>,
  db: Pick<ReturnType<typeof requireDb>, "select">,
  access: { organizationId: string; actor: { userId: string } },
  scope: string,
  body: unknown
) {
  const key = c.req.header("Idempotency-Key");
  if (!key) throw new AppError("idempotency_key_required", "Idempotency-Key header is required", 400);

  const requestHash = await sha256Hex(JSON.stringify(body));
  const [existing] = await db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.organizationId, access.organizationId), eq(idempotencyKeys.userId, access.actor.userId), eq(idempotencyKeys.scope, scope), eq(idempotencyKeys.key, key)))
    .limit(1);

  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new AppError("idempotency_key_conflict", "Idempotency-Key was already used with a different payload", 409);
    }

    if (existing.responseStatus && existing.responseBody) {
      return { key, requestHash, scope, replay: { status: existing.responseStatus, body: existing.responseBody } };
    }

    throw new AppError("idempotency_key_in_progress", "Idempotent request is already in progress", 409);
  }

  return { key, requestHash, scope };
}

export async function reserveIdempotency(
  db: Pick<ReturnType<typeof requireDb>, "insert">,
  access: { organizationId: string; actor: { userId: string } },
  idempotency: { key: string; requestHash: string; scope: string }
) {
  const [inserted] = await db.insert(idempotencyKeys).values({
    organizationId: access.organizationId,
    userId: access.actor.userId,
    key: idempotency.key,
    scope: idempotency.scope,
    requestHash: idempotency.requestHash,
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24)
  }).onConflictDoNothing({ target: [idempotencyKeys.organizationId, idempotencyKeys.userId, idempotencyKeys.scope, idempotencyKeys.key] }).returning({ id: idempotencyKeys.id });
  if (!inserted) throw new AppError("idempotency_key_in_progress", "Idempotent request is already in progress", 409);
}

async function lockAggregate(tx: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function requireOrderLocation(db: Database, access: OrganizationAccess, orderId: string) {
  const [order] = await db.select({ ticketId: orders.ticketId }).from(orders)
    .where(and(eq(orders.organizationId, access.organizationId), eq(orders.id, orderId))).limit(1);
  if (!order) throw new AppError("order_not_found", "Order was not found", 404);
  await requireTicketLocation(db, access, order.ticketId);
}

async function requireBillLocation(db: Database, access: OrganizationAccess, billId: string) {
  const [bill] = await db.select({ ticketId: bills.ticketId }).from(bills)
    .where(and(eq(bills.organizationId, access.organizationId), eq(bills.id, billId))).limit(1);
  if (!bill) throw new AppError("bill_not_found", "Bill was not found", 404);
  await requireTicketLocation(db, access, bill.ticketId);
}

async function requireTicketLocation(tx: Pick<ReturnType<typeof requireDb>, "select">, access: OrganizationAccess, ticketId: string) {
  const [ticket] = await tx.select({ locationId: tickets.locationId }).from(tickets).where(and(eq(tickets.organizationId, access.organizationId), eq(tickets.id, ticketId))).limit(1);
  if (!ticket) throw new AppError("ticket_not_found", "Ticket was not found", 404);
  await requireLocationAccess(tx as unknown as Database, access, ticket.locationId);
}

export async function completeIdempotency(
  db: Pick<ReturnType<typeof requireDb>, "update">,
  access: { organizationId: string; actor: { userId: string } },
  idempotency: { key: string; scope: string },
  status: number,
  body: Record<string, unknown>
) {
  await db
    .update(idempotencyKeys)
    .set({ responseStatus: status, responseBody: body })
    .where(and(eq(idempotencyKeys.organizationId, access.organizationId), eq(idempotencyKeys.userId, access.actor.userId), eq(idempotencyKeys.scope, idempotency.scope), eq(idempotencyKeys.key, idempotency.key)));
}

async function ticketOutstanding(db: Pick<ReturnType<typeof requireDb>, "select">, organizationId: string, ticketId: string) {
  const ticketBills = await db.select().from(bills).where(and(eq(bills.organizationId, organizationId), eq(bills.ticketId, ticketId), eq(bills.status, "ISSUED")));
  const dues = [];
  for (const bill of ticketBills) {
    dues.push(subtractDecimal(bill.total, await capturedAmount(db, organizationId, bill.id)));
  }

  return addDecimals(dues);
}

async function ticketPaidAmount(db: Pick<ReturnType<typeof requireDb>, "select">, organizationId: string, ticketId: string) {
  const ticketBills = await db.select().from(bills).where(and(eq(bills.organizationId, organizationId), eq(bills.ticketId, ticketId)));
  const amounts = [];
  for (const bill of ticketBills) {
    amounts.push(await capturedAmount(db, organizationId, bill.id));
  }

  return addDecimals(amounts);
}

async function ensureExists(
  db: Pick<ReturnType<typeof requireDb>, "select">,
  table: typeof locations | typeof employees,
  organizationId: string,
  id: string,
  code: string
) {
  const [row] = await db.select({ id: table.id }).from(table).where(and(eq(table.organizationId, organizationId), eq(table.id, id))).limit(1);
  if (!row) throw new AppError(code, "Referenced resource does not exist in this organization", 404);
}

function readId(c: Context<AppBindings>) {
  const id = c.req.param()["id"];
  if (!id || !z.string().uuid().safeParse(id).success) throw new AppError("validation_failed", "Resource ID must be a UUID", 400);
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
