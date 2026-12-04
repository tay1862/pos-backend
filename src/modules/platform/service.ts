import { timingSafeEqual } from "node:crypto";
import { and, asc, count, desc, eq, gt, ilike, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  auditLogs,
  employeeLocations,
  employeeRoles,
  employees,
  invitations,
  locations,
  organizationMemberships,
  organizations,
  permissions,
  rolePermissions,
  roles,
  users
} from "../../db/schema";
import { employeeKitchenStations, receiptPrinters } from "../../db/pilot-kitchen-schema";
import type { Context } from "hono";
import type { AppBindings, AppDependencies } from "../../http/context";
import { AppError } from "../../infra/errors";
import { createOpaqueToken, sha256Hex } from "../../infra/crypto";
import { canonicalPilotRole, managerOnlyPermissionCodes, ownerOnlyPermissionCodes, ownerRolePermissions, pilotRolePermissions, platformPermissions } from "../../domain/permissions";
import { createUser, invitationUrl, publicUser } from "../auth/service";
import { parseCursor, parseJsonBody } from "../../http/validation";
import { writeAudit } from "../audit/service";
import { listEffectiveOrganizationPermissions, requireOrganizationAccess } from "./access";
import { setRlsContext } from "../../db/rls";

const bootstrapAdminSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  password: z.string().min(12).max(256).optional(),
  bootstrapToken: z.string().max(256).optional()
});

const createOrganizationSchema = z.object({
  name: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/),
  ownerEmail: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  ownerName: z.string().trim().min(1).max(120)
});

const updateOrganizationSchema = z.object({
  name: z.string().min(1).optional(),
  baseCurrency: z.string().length(3).optional(),
  timezone: z.string().min(1).optional(),
  businessDayStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  taxEnabled: z.boolean().optional(),
  receiptPhone: z.string().trim().max(40).nullable().optional(),
  receiptLogoUrl: z.string().trim().max(500).refine((value) => {
    if (/^\/pos\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:png|jpg|jpeg|webp|svg)$/i.test(value)) return true;
    try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; } catch { return false; }
  }, "Use an HTTPS URL or a local receipt image path under /pos/").nullable().optional(),
  serviceChargeEnabled: z.boolean().optional(),
  version: z.number().int().positive()
});

const createLocationSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1).max(32),
  timezone: z.string().min(1).default("Asia/Vientiane"),
  defaultPaymentTiming: z.enum(["PREPAY", "POSTPAY"]).default("POSTPAY")
});

const createEmployeeSchema = z.object({
  displayName: z.string().min(1),
  email: z.string().email().optional(),
  locationIds: z.array(z.string().uuid()).default([]),
  roleIds: z.array(z.string().uuid()).default([])
});

const staffInvitationSchema = z.object({
  email: z.string().trim().max(254).email().transform((email) => email.toLowerCase()),
  displayName: z.string().trim().min(1).max(120),
  locationIds: z.array(z.string().uuid()).min(1).max(40),
  roleIds: z.array(z.string().uuid()).min(1).max(20)
});

const updateAssignmentsSchema = z.object({
  roleIds: z.array(z.string().uuid()).max(20).optional(),
  locationIds: z.array(z.string().uuid()).min(1).max(40).optional()
}).refine((body) => body.roleIds !== undefined || body.locationIds !== undefined, "Provide role or location assignments");

const createRoleSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().optional(),
  permissionCodes: z.array(z.string()).default([])
});

export async function handleBootstrapAdmin(c: Context<AppBindings>, deps: AppDependencies) {
  const body = await parseJsonBody(c, bootstrapAdminSchema);
  if ((!deps.accessIdentity && !body.password) || (deps.accessIdentity && deps.accessIdentity.email !== body.email.toLowerCase())) {
    throw new AppError("bootstrap_not_authorized", "Platform bootstrap is not authorized", 403);
  }
  const expectedToken = deps.config.PLATFORM_BOOTSTRAP_TOKEN;
  if (!expectedToken && deps.config.NODE_ENV === "production") {
    throw new AppError("bootstrap_disabled", "Platform bootstrap is not configured", 503);
  }
  if (expectedToken || body.bootstrapToken) {
    const expected = Buffer.from(await sha256Hex(expectedToken ?? ""), "hex");
    const supplied = Buffer.from(await sha256Hex(body.bootstrapToken ?? ""), "hex");
    if (!timingSafeEqual(expected, supplied)) {
      throw new AppError("bootstrap_not_authorized", "Platform bootstrap is not authorized", 403);
    }
  }
  if (body.email.toLowerCase() !== deps.config.PLATFORM_ADMIN_EMAIL.toLowerCase()) {
    throw new AppError("bootstrap_not_authorized", "Platform bootstrap is not authorized", 403);
  }
  const db = requireDb(deps);

  const user = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('pos:initial-platform-bootstrap', 0))`);
    const [userCount] = await tx.select({ value: count() }).from(users);
    if (Number(userCount?.value ?? 0) > 0) {
      throw new AppError("bootstrap_locked", "Platform admin bootstrap is available only before users exist", 409);
    }
    const created = await createUser(tx, deps.accessIdentity
      ? { email: body.email, name: body.name, accessOnly: true, platformAdmin: true }
      : { email: body.email, name: body.name, password: body.password!, platformAdmin: true });
    await writeAudit(tx, {
      actorUserId: created.id,
      action: "CREATE",
      entityType: "platform_admin",
      entityId: created.id,
      requestId: c.get("requestId")
    });
    return created;
  });

  c.header("Cache-Control", "no-store");
  return c.json({ data: { user: publicUser(user) } }, 201);
}

export async function handleCreateOrganization(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const body = await parseJsonBody(c, createOrganizationSchema);
  const db = requireDb(deps);
  const [platformUser] = await db.select().from(users).where(eq(users.id, actor.userId)).limit(1);

  if (!platformUser?.platformAdmin) {
    throw new AppError("forbidden", "Platform admin access is required", 403);
  }

  const invitationToken = createOpaqueToken();
  const invitationHash = await sha256Hex(invitationToken);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7);

  const created = await db.transaction(async (tx) => {
    await setRlsContext(tx, { platformAdmin: true, local: true });
    await tx.insert(permissions).values(platformPermissions.map((code) => ({ code, description: code }))).onConflictDoNothing();

    const [organization] = await tx
      .insert(organizations)
      .values({
        name: body.name,
        slug: body.slug,
        baseCurrency: "LAK",
        timezone: "Asia/Vientiane"
      })
      .returning();

    if (!organization) throw new AppError("organization_create_failed", "Unable to create organization", 500);
    await setRlsContext(tx, { organizationId: organization.id, platformAdmin: true, local: true });

    const [ownerUser] = await tx.select().from(users).where(eq(users.email, body.ownerEmail.toLowerCase())).limit(1);
    // Access does not exist until the invited identity accepts.
    const [ownerEmployee] = await tx
      .insert(employees)
      .values({ organizationId: organization.id, displayName: body.ownerName, active: false })
      .returning();
    if (!ownerEmployee) throw new AppError("employee_create_failed", "Unable to reserve the owner profile", 500);

    const [ownerRole] = await tx
      .insert(roles)
      .values({
        organizationId: organization.id,
        name: "Owner",
        description: "Full organization access",
        system: true
      })
      .returning();

    if (!ownerRole) throw new AppError("role_create_failed", "Unable to create the owner role", 500);
    {
      await tx
        .insert(rolePermissions)
        .values(ownerRolePermissions.map((permissionCode) => ({ organizationId: organization.id, roleId: ownerRole.id, permissionCode })))
        .onConflictDoNothing();
      await tx.insert(employeeRoles).values({ organizationId: organization.id, employeeId: ownerEmployee.id, roleId: ownerRole.id }).onConflictDoNothing();
    }

    const [invitation] = await tx
      .insert(invitations)
      .values({
        organizationId: organization.id,
        email: body.ownerEmail.toLowerCase(),
        targetEmployeeId: ownerEmployee.id,
        targetUserId: ownerUser?.id,
        grantsOwner: true,
        tokenHash: invitationHash,
        invitedByUserId: actor.userId,
        expiresAt
      })
      .returning();

    if (!invitation) throw new AppError("invitation_create_failed", "Unable to create the owner invitation", 500);
    await writeAudit(tx, {
      organizationId: organization.id,
      actorUserId: actor.userId,
      action: "CREATE",
      entityType: "organization",
      entityId: organization.id,
      requestId: c.get("requestId"),
      metadata: { ownerInvitationId: invitation?.id, targetEmployeeId: ownerEmployee.id }
    });

    return { organization, invitation };
  });

  c.header("Cache-Control", "no-store");
  return c.json(
    {
      data: {
        organization: created.organization,
        ownerInvitation: {
          id: created.invitation?.id,
          email: body.ownerEmail.toLowerCase(),
          expiresAt,
          url: invitationUrl(deps.config.INVITATION_BASE_URL, invitationToken)
        }
      }
    },
    201
  );
}

export async function handleReissueOwnerInvitation(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps);
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) throw new AppError("validation_failed", "Organization id must be a UUID", 400);
  const [platformUser] = await db.select({ platformAdmin: users.platformAdmin }).from(users).where(eq(users.id, actor.userId)).limit(1);
  if (!platformUser?.platformAdmin) throw new AppError("forbidden", "Platform admin access is required", 403);

  const token = createOpaqueToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7);
  const invitation = await db.transaction(async (tx) => {
    const org = id.data;
    await setRlsContext(tx, { organizationId: org, platformAdmin: false, local: true });
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`retry-owner-invite:${org}`}, 0))`);
    const [previous] = await tx.select().from(invitations).where(and(
      eq(invitations.organizationId, org), eq(invitations.grantsOwner, true), isNotNull(invitations.targetEmployeeId)
    )).orderBy(desc(invitations.createdAt), desc(invitations.id)).limit(1).for("update");
    if (!previous || !previous.targetEmployeeId) throw new AppError("owner_invitation_not_found", "An owner setup reservation was not found", 404);
    const [existingOwner] = await tx.select({ id: organizationMemberships.id }).from(organizationMemberships).where(and(
      eq(organizationMemberships.organizationId, org), eq(organizationMemberships.isOwner, true)
    )).limit(1);
    if (previous.status === "ACCEPTED" || existingOwner) throw new AppError("owner_already_active", "Ownership was already activated; invitation cannot be reissued", 409);
    const [reserved] = await tx.select({ id: employees.id }).from(employees).where(and(
      eq(employees.organizationId, org), eq(employees.id, previous.targetEmployeeId), eq(employees.active, false), isNull(employees.userId)
    )).limit(1);
    if (!reserved) throw new AppError("invitation_grant_unavailable", "The reserved owner profile is no longer available", 409);

    if (previous.status === "PENDING") await tx.update(invitations).set({ status: "REVOKED", revokedAt: new Date() })
      .where(and(eq(invitations.organizationId, org), eq(invitations.id, previous.id), eq(invitations.status, "PENDING")));
    const [reissued] = await tx.insert(invitations).values({
      organizationId: org, targetEmployeeId: reserved.id, targetUserId: previous.targetUserId, grantsOwner: true,
      invitedByUserId: actor.userId, email: previous.email, tokenHash, expiresAt
    }).returning({ id: invitations.id, email: invitations.email, expiresAt: invitations.expiresAt });
    if (!reissued) throw new AppError("invitation_create_failed", "Unable to reissue the owner invitation", 500);
    await writeAudit(tx, { organizationId: org, actorUserId: actor.userId, action: "CREATE",
      entityType: "invitation", entityId: reissued.id, requestId: c.get("requestId"), metadata: { replacedInvitationId: previous.id } });
    return reissued;
  });

  c.header("Cache-Control", "no-store");
  return c.json({ data: { ...invitation, url: invitationUrl(deps.config.INVITATION_BASE_URL, token) } }, 201);
}

export async function handleMe(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps);
  const [user] = await db.select().from(users).where(eq(users.id, actor.userId)).limit(1);
  return c.json({ data: { user: user ? publicUser(user) : undefined } });
}

export async function handleMyOrganizations(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps);
  const rows = await db.transaction(async (tx) => {
    await setRlsContext(tx, { platformAdmin: true, local: true });
    return tx
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        baseCurrency: organizations.baseCurrency,
        timezone: organizations.timezone,
        isOwner: organizationMemberships.isOwner,
        membershipStatus: organizationMemberships.status
      })
      .from(organizationMemberships)
      .innerJoin(organizations, eq(organizations.id, organizationMemberships.organizationId))
      .where(and(eq(organizationMemberships.userId, actor.userId), eq(organizationMemberships.status, "ACTIVE")))
      .orderBy(asc(organizations.name));
  });

  return c.json({ data: rows });
}

const posContextReadPermissions = ["organization.view", "locations.manage", "tickets.view", "tickets.create", "payments.create", "kitchen.view", "kitchen.update"] as const;

export async function handleGetOrganization(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, posContextReadPermissions);
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, access.organizationId)).limit(1);
  if (!organization) throw new AppError("organization_not_found", "Organization was not found", 404);
  const effectivePermissions = await listEffectiveOrganizationPermissions(db, access);
  return c.json({ data: { ...organization, permissions: effectivePermissions } });
}

export async function handlePatchOrganization(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "organization.update");
  const body = await parseJsonBody(c, updateOrganizationSchema);

  const [updated] = await db
    .update(organizations)
    .set({
      name: body.name,
      baseCurrency: body.baseCurrency,
      timezone: body.timezone,
      businessDayStart: body.businessDayStart,
      taxEnabled: body.taxEnabled,
      receiptPhone: body.receiptPhone,
      receiptLogoUrl: body.receiptLogoUrl,
      serviceChargeEnabled: body.serviceChargeEnabled,
      version: sql`${organizations.version} + 1`,
      updatedAt: new Date()
    })
    .where(and(eq(organizations.id, access.organizationId), eq(organizations.version, body.version)))
    .returning();

  if (!updated) throw new AppError("version_conflict", "Organization was changed by another request", 409);
  await writeAudit(db, {
    organizationId: access.organizationId,
    actorUserId: access.actor.userId,
    action: "UPDATE",
    entityType: "organization",
    entityId: access.organizationId,
    requestId: c.get("requestId")
  });

  return c.json({ data: updated });
}

export async function handleListLocations(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, posContextReadPermissions);
  const rows = await db.select().from(locations).where(and(eq(locations.organizationId, access.organizationId), access.isOwner ? undefined : inArray(locations.id, access.locationIds))).orderBy(asc(locations.name));
  return c.json({ data: rows });
}

export async function handleCreateLocation(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "locations.manage");
  const body = await parseJsonBody(c, createLocationSchema);
  const [location] = await db.insert(locations).values({ ...body, organizationId: access.organizationId }).returning();

  await writeAudit(db, {
    organizationId: access.organizationId,
    actorUserId: access.actor.userId,
    action: "CREATE",
    entityType: "location",
    entityId: location?.id,
    requestId: c.get("requestId")
  });

  return c.json({ data: location }, 201);
}

export async function handleListEmployees(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can manage staff and roles", 403);
  const url = new URL(c.req.url);
  const search = url.searchParams.get("search");
  const rows = await db
    .select()
    .from(employees)
    .where(search ? and(eq(employees.organizationId, access.organizationId), ilike(employees.displayName, `%${search}%`)) : eq(employees.organizationId, access.organizationId))
    .orderBy(asc(employees.displayName))
    .limit(100);

  const ids = rows.map((row) => row.id);
  if (!ids.length) return c.json({ data: [] });
  const [assignedRoles, assignedLocations, assignedStations] = await Promise.all([
    db.select().from(employeeRoles).where(and(eq(employeeRoles.organizationId, access.organizationId), inArray(employeeRoles.employeeId, ids))),
    db.select().from(employeeLocations).where(and(eq(employeeLocations.organizationId, access.organizationId), inArray(employeeLocations.employeeId, ids))),
    db.select().from(employeeKitchenStations).where(and(eq(employeeKitchenStations.organizationId, access.organizationId), inArray(employeeKitchenStations.employeeId, ids)))
  ]);
  return c.json({ data: rows.map((row) => ({
    ...row,
    roleIds: assignedRoles.filter((entry) => entry.employeeId === row.id).map((entry) => entry.roleId),
    locationIds: assignedLocations.filter((entry) => entry.employeeId === row.id).map((entry) => entry.locationId),
    stationIds: assignedStations.filter((entry) => entry.employeeId === row.id).map((entry) => entry.stationId)
  })) });
}

export async function handleCreateEmployee(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can manage staff and roles", 403);
  const body = await parseJsonBody(c, createEmployeeSchema);
  if (new Set(body.locationIds).size !== body.locationIds.length || new Set(body.roleIds).size !== body.roleIds.length) {
    throw new AppError("duplicate_assignment", "Location and role assignments must be unique", 400);
  }
  const [linkedUser] = body.email ? await db.select().from(users).where(eq(users.email, body.email.toLowerCase())).limit(1) : [];

  const created = await db.transaction(async (tx) => {
    if (body.locationIds.length > 0) {
      const rows = await tx
        .select({ id: locations.id })
        .from(locations)
        .where(and(eq(locations.organizationId, access.organizationId), inArray(locations.id, body.locationIds)));
      if (rows.length !== body.locationIds.length) throw new AppError("location_not_found", "One or more locations do not belong to this organization", 400);
    }
    if (body.roleIds.length > 0) {
      const rows = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.organizationId, access.organizationId), eq(roles.system, false), inArray(roles.id, body.roleIds)));
      if (rows.length !== body.roleIds.length) throw new AppError("role_not_found", "One or more roles do not belong to this organization", 400);
    }
    const [employee] = await tx
      .insert(employees)
      .values({
        organizationId: access.organizationId,
        userId: linkedUser?.id,
        displayName: body.displayName
      })
      .returning();

    if (!employee) throw new AppError("employee_create_failed", "Unable to create employee", 500);

    if (body.locationIds.length > 0) {
      await tx
        .insert(employeeLocations)
        .values(body.locationIds.map((locationId) => ({ organizationId: access.organizationId, employeeId: employee.id, locationId })))
        .onConflictDoNothing();
    }

    if (body.roleIds.length > 0) {
      await tx
        .insert(employeeRoles)
        .values(body.roleIds.map((roleId) => ({ organizationId: access.organizationId, employeeId: employee.id, roleId })))
        .onConflictDoNothing();
    }

    await writeAudit(tx, {
      organizationId: access.organizationId,
      actorUserId: access.actor.userId,
      action: "CREATE",
      entityType: "employee",
      entityId: employee.id,
      requestId: c.get("requestId")
    });

    return employee;
  });

  return c.json({ data: created }, 201);
}

export async function handleUpdateEmployeeAssignments(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can assign staff duties", 403);
  const parsedId = z.string().uuid().safeParse(c.req.param("id"));
  if (!parsedId.success) throw new AppError("validation_failed", "Employee id must be a UUID", 400);
  const id = parsedId.data;
  const body = await parseJsonBody(c, updateAssignmentsSchema);
  for (const values of [body.roleIds, body.locationIds]) {
    if (values && new Set(values).size !== values.length) throw new AppError("duplicate_assignment", "Assignments must be unique", 400);
  }
  const organizationId = access.organizationId;
  const data = await db.transaction(async (tx) => {
    const [employee] = await tx.select().from(employees).where(and(eq(employees.organizationId, organizationId), eq(employees.id, id))).limit(1).for("update");
    if (!employee) throw new AppError("employee_not_found", "Employee was not found", 404);
    if (employee.userId) {
      const [membership] = await tx.select({ isOwner: organizationMemberships.isOwner }).from(organizationMemberships)
        .where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, employee.userId))).limit(1);
      if (membership?.isOwner) throw new AppError("owner_protected", "Owner duties cannot be changed through staff management", 409);
    }
    const roleFilter = and(eq(employeeRoles.organizationId, organizationId), eq(employeeRoles.employeeId, id));
    const locationFilter = and(eq(employeeLocations.organizationId, organizationId), eq(employeeLocations.employeeId, id));
    const priorRoles = await tx.select({ roleId: employeeRoles.roleId }).from(employeeRoles).where(roleFilter);
    const priorLocations = await tx.select({ locationId: employeeLocations.locationId }).from(employeeLocations).where(locationFilter);
    const printerFilter = and(eq(receiptPrinters.organizationId, organizationId), eq(receiptPrinters.employeeId, id));
    const priorPrintLocations = await tx.select({ locationId: receiptPrinters.locationId }).from(receiptPrinters).where(printerFilter);
    if (body.roleIds) {
      const rolesFound = body.roleIds.length ? await tx.select({ id: roles.id, name: roles.name }).from(roles)
        .where(and(eq(roles.organizationId, organizationId), eq(roles.system, false), inArray(roles.id, body.roleIds))) : [];
      if (rolesFound.length !== body.roleIds.length) throw new AppError("role_not_found", "Assign only staff roles from this organization", 400);
      await tx.delete(employeeRoles).where(roleFilter);
      if (body.roleIds.length) await tx.insert(employeeRoles).values(body.roleIds.map((roleId) => ({ organizationId, employeeId: id, roleId })));
      if (!rolesFound.some(({ name }) => name === "Manager")) await tx.delete(receiptPrinters).where(printerFilter);
    }
    if (body.locationIds) {
      const locationsFound = await tx.select({ id: locations.id }).from(locations)
        .where(and(eq(locations.organizationId, organizationId), eq(locations.active, true), inArray(locations.id, body.locationIds)));
      if (locationsFound.length !== body.locationIds.length) throw new AppError("location_not_found", "Assign only active locations from this organization", 400);
      const removed = priorLocations.filter(({ locationId }) => !body.locationIds?.includes(locationId)).map(({ locationId }) => locationId);
      if (removed.length) await tx.delete(employeeLocations).where(and(locationFilter, inArray(employeeLocations.locationId, removed)));
      await tx.insert(employeeLocations).values(body.locationIds.map((locationId) => ({ organizationId, employeeId: id, locationId }))).onConflictDoNothing();
    }
    const roleIds = body.roleIds ?? priorRoles.map(({ roleId }) => roleId);
    const locationIds = body.locationIds ?? priorLocations.map(({ locationId }) => locationId);
    const assignedPrintLocations = await tx.select({ locationId: receiptPrinters.locationId }).from(receiptPrinters).where(printerFilter);
    const removedPrinterLocationIds = priorPrintLocations.filter(({ locationId }) =>
      !assignedPrintLocations.some((assignment) => assignment.locationId === locationId)).map(({ locationId }) => locationId);
    await writeAudit(tx, {
      organizationId, actorUserId: access.actor.userId, action: "UPDATE", entityType: "employee_assignments", entityId: id, requestId: c.get("requestId"),
      metadata: { previous: { roleIds: priorRoles.map((v) => v.roleId), locationIds: priorLocations.map((v) => v.locationId) }, roleIds, locationIds, removedPrinterLocationIds }
    });
    return { id, roleIds, locationIds };
  });
  return c.json({ data });
}

export async function handleDeactivateEmployee(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can deactivate staff", 403);
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) throw new AppError("validation_failed", "Employee id must be a UUID", 400);
  const { reason } = await parseJsonBody(c, z.object({ reason: z.string().trim().min(1).max(240) }));
  const result = await db.transaction(async (tx) => {
    const [employee] = await tx.select().from(employees).where(and(
      eq(employees.organizationId, access.organizationId), eq(employees.id, id.data)
    )).limit(1).for("update");
    if (!employee || !employee.userId) throw new AppError("employee_not_found", "Linked employee was not found", 404);

    const membershipFilter = and(eq(organizationMemberships.organizationId, access.organizationId),
      eq(organizationMemberships.userId, employee.userId));
    const [membership] = await tx.select().from(organizationMemberships).where(membershipFilter).limit(1).for("update");
    if (!membership) throw new AppError("employee_not_found", "Employee membership was not found", 404);
    if (membership.isOwner) throw new AppError("owner_protected", "Organization owners cannot be deactivated through staff management", 409);
    if (!employee.active && membership.status === "SUSPENDED") return { id: employee.id, active: false };

    await tx.update(organizationMemberships).set({ status: "SUSPENDED", updatedAt: new Date() }).where(membershipFilter);
    await tx.update(employees).set({ active: false, updatedAt: new Date(), version: sql`${employees.version} + 1` }).where(and(
      eq(employees.organizationId, access.organizationId), eq(employees.id, employee.id)
    ));
    const removedPrinters = await tx.delete(receiptPrinters)
      .where(and(eq(receiptPrinters.organizationId, access.organizationId), eq(receiptPrinters.employeeId, employee.id)))
      .returning({ locationId: receiptPrinters.locationId });
    await writeAudit(tx, { organizationId: access.organizationId, actorUserId: access.actor.userId, action: "REVOKE",
      entityType: "employee", entityId: employee.id, requestId: c.get("requestId"),
      metadata: { membershipId: membership.id, reason, removedPrinterLocationIds: removedPrinters.map(({ locationId }) => locationId) } });
    return { id: employee.id, active: false };
  });
  return c.json({ data: result });
}

export async function handleCreateStaffInvitation(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can invite staff", 403);
  const body = await parseJsonBody(c, staffInvitationSchema);
  if (new Set(body.locationIds).size !== body.locationIds.length || new Set(body.roleIds).size !== body.roleIds.length) {
    throw new AppError("duplicate_assignment", "Location and role assignments must be unique", 400);
  }

  const token = createOpaqueToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7);
  const id = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`staff-invite:${access.organizationId}:${body.email}`}, 0))`);
    const [pending] = await tx.select({ id: invitations.id }).from(invitations).where(and(
      eq(invitations.organizationId, access.organizationId), eq(invitations.email, body.email),
      eq(invitations.status, "PENDING"), gt(invitations.expiresAt, new Date())
    )).limit(1);
    if (pending) throw new AppError("invitation_pending", "Revoke the pending invitation before creating another one", 409);

    const [targetUser] = await tx.select({ id: users.id }).from(users).where(eq(users.email, body.email)).limit(1);
    if (targetUser) {
      const [membership] = await tx.select({ id: organizationMemberships.id }).from(organizationMemberships).where(and(
        eq(organizationMemberships.organizationId, access.organizationId), eq(organizationMemberships.userId, targetUser.id)
      )).limit(1);
      const [employee] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.organizationId, access.organizationId), eq(employees.userId, targetUser.id))).limit(1);
      if (membership || employee) throw new AppError("staff_already_linked", "This account already has a profile or membership in this organization", 409);
    }

    const assignedLocations = await tx.select({ id: locations.id }).from(locations).where(and(
      eq(locations.organizationId, access.organizationId), eq(locations.active, true), inArray(locations.id, body.locationIds)
    ));
    if (assignedLocations.length !== body.locationIds.length) throw new AppError("location_not_found", "Assign only active locations from this organization", 400);
    const assignedRoles = await tx.select({ id: roles.id }).from(roles).where(and(
      eq(roles.organizationId, access.organizationId), eq(roles.system, false), inArray(roles.id, body.roleIds)
    ));
    if (assignedRoles.length !== body.roleIds.length) throw new AppError("role_not_found", "Assign only staff roles from this organization", 400);

    const [employee] = await tx.insert(employees).values({ organizationId: access.organizationId, displayName: body.displayName, active: false }).returning();
    if (!employee) throw new AppError("employee_create_failed", "Unable to reserve the staff profile", 500);
    await tx.insert(employeeLocations).values(body.locationIds.map((locationId) => ({ organizationId: access.organizationId, employeeId: employee.id, locationId })));
    await tx.insert(employeeRoles).values(body.roleIds.map((roleId) => ({ organizationId: access.organizationId, employeeId: employee.id, roleId })));
    const [invitation] = await tx.insert(invitations).values({
      organizationId: access.organizationId, targetEmployeeId: employee.id, targetUserId: targetUser?.id,
      email: body.email, tokenHash, invitedByUserId: access.actor.userId, expiresAt
    }).returning({ id: invitations.id });
    if (!invitation) throw new AppError("invitation_create_failed", "Unable to create the invitation", 500);
    await writeAudit(tx, {
      organizationId: access.organizationId, actorUserId: access.actor.userId, action: "CREATE",
      entityType: "invitation", entityId: invitation.id, requestId: c.get("requestId"),
      metadata: { targetEmployeeId: employee.id, roleIds: body.roleIds, locationIds: body.locationIds }
    });
    return invitation.id;
  });

  c.header("Cache-Control", "no-store");
  return c.json({ data: { id, email: body.email, expiresAt, url: invitationUrl(deps.config.INVITATION_BASE_URL, token) } }, 201);
}

export async function handleListStaffInvitations(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can view staff invitations", 403);
  const rows = await db.select({ id: invitations.id, email: invitations.email, status: invitations.status,
    expiresAt: invitations.expiresAt, createdAt: invitations.createdAt, acceptedAt: invitations.acceptedAt, revokedAt: invitations.revokedAt })
    .from(invitations)
    .where(and(eq(invitations.organizationId, access.organizationId), eq(invitations.grantsOwner, false), isNotNull(invitations.targetEmployeeId)))
    .orderBy(desc(invitations.createdAt)).limit(100);
  const now = new Date();
  return c.json({ data: rows.map((row) => ({ ...row, status: row.status === "PENDING" && row.expiresAt <= now ? "EXPIRED" : row.status })) });
}

export async function handleRevokeStaffInvitation(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "employees.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can revoke staff invitations", 403);
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) throw new AppError("validation_failed", "Invitation id must be a UUID", 400);
  const [revoked] = await db.update(invitations).set({ status: "REVOKED", revokedAt: new Date() }).where(and(
    eq(invitations.organizationId, access.organizationId), eq(invitations.id, id.data), eq(invitations.grantsOwner, false), isNotNull(invitations.targetEmployeeId),
    eq(invitations.status, "PENDING"), isNull(invitations.acceptedAt)
  )).returning({ id: invitations.id });
  if (!revoked) throw new AppError("invitation_unavailable", "Pending staff invitation was not found", 404);
  await writeAudit(db, { organizationId: access.organizationId, actorUserId: access.actor.userId, action: "REVOKE",
    entityType: "invitation", entityId: revoked.id, requestId: c.get("requestId") });
  return c.json({ data: { id: revoked.id, status: "REVOKED" } });
}

export async function handleListPermissions(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "roles.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can manage roles", 403);
  const stored = await db.select().from(permissions);
  const descriptions = new Map(stored.map(({ code, description }) => [code, description]));
  return c.json({ data: [...platformPermissions].sort().map((code) => ({ code, description: descriptions.get(code) ?? code })) });
}

export async function handleListRoles(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "roles.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can manage staff and roles", 403);
  const rows = await db.select().from(roles).where(eq(roles.organizationId, access.organizationId)).orderBy(asc(roles.name));
  return c.json({ data: rows });
}

export async function handleCreateRole(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "roles.manage");
  if (!access.isOwner) throw new AppError("owner_required", "Only the organization owner can manage staff and roles", 403);
  const body = await parseJsonBody(c, createRoleSchema);
  if (["cashier", "owner"].includes(body.name.toLowerCase())) throw new AppError("reserved_role_name", "Use the Manager role for checkout; Owner is not a staff role", 400);
  const canonicalRole = canonicalPilotRole(body.name);
  const roleName = canonicalRole ?? body.name;
  const permissionCodes = canonicalRole ? [...pilotRolePermissions[canonicalRole]] : body.permissionCodes;
  if (permissionCodes.some((code) => ownerOnlyPermissionCodes.has(code) || (managerOnlyPermissionCodes.has(code) && canonicalRole !== "Manager"))) {
    throw new AppError("reserved_permission", "This permission is assigned only through its designated role", 400);
  }
  const unknownPermissions = body.permissionCodes.filter((code) => !platformPermissions.includes(code as never));

  if (unknownPermissions.length > 0) {
    throw new AppError("unknown_permissions", "One or more permissions are not supported", 400, unknownPermissions);
  }

  const role = await db.transaction(async (tx) => {
    await tx.insert(permissions).values(platformPermissions.map((code) => ({ code, description: code }))).onConflictDoNothing();
    const [created] = await tx
      .insert(roles)
      .values({
        organizationId: access.organizationId,
        name: roleName,
        description: body.description
      })
      .returning();

    if (!created) throw new AppError("role_create_failed", "Unable to create role", 500);

    if (permissionCodes.length > 0) {
      await tx
        .insert(rolePermissions)
        .values(permissionCodes.map((permissionCode) => ({ organizationId: access.organizationId, roleId: created.id, permissionCode })))
        .onConflictDoNothing();
    }

    await writeAudit(tx, {
      organizationId: access.organizationId,
      actorUserId: access.actor.userId,
      action: "CREATE",
      entityType: "role",
      entityId: created.id,
      requestId: c.get("requestId")
    });

    return created;
  });

  return c.json({ data: role }, 201);
}

export async function handleAuditLogs(c: Context<AppBindings>, deps: AppDependencies) {
  const db = requireDb(deps);
  const access = await requireOrganizationAccess(c, db, "audit.view");
  const { limit } = parseCursor(new URL(c.req.url));
  const rows = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.organizationId, access.organizationId))
    .orderBy(sql`${auditLogs.createdAt} desc`)
    .limit(limit);

  return c.json({ data: rows, page: { limit } });
}

function requireDb(deps: AppDependencies) {
  if (!deps.db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  return deps.db;
}

function requireActor(c: Context<AppBindings>) {
  const actor = c.get("actor");
  if (!actor) throw new AppError("unauthenticated", "Authentication is required", 401);
  return actor;
}
