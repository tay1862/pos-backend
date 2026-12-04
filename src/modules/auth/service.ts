import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { employeeLocations, employeeRoles, employees, invitations, locations, organizationMemberships, roles, sessions, users } from "../../db/schema";
import type { Database } from "../../db";
import type { Context } from "hono";
import { AppError } from "../../infra/errors";
import { createOpaqueToken, hashSecret, sha256Hex, verifySecret } from "../../infra/crypto";
import type { AppBindings, AppDependencies } from "../../http/context";
import { parseJsonBody } from "../../http/validation";
import { writeAudit } from "../audit/service";
import { setRlsContext } from "../../db/rls";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8)
});

const acceptInvitationSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  name: z.string().trim().min(1).max(120).optional(),
  password: z.string().min(12).max(256).optional()
});

export function sessionCookieOptions(config: AppDependencies["config"]) {
  return {
    httpOnly: true,
    secure: config.NODE_ENV === "production",
    sameSite: "Lax" as const,
    path: "/",
    maxAge: 60 * 60 * 24 * 30
  };
}

export async function handleLogin(c: Context<AppBindings>, deps: AppDependencies) {
  const body = deps.accessIdentity ? undefined : await parseJsonBody(c, loginSchema);
  const db = requireDb(deps.db);
  const email = deps.accessIdentity?.email ?? body?.email.toLowerCase();
  if (!email) throw new AppError("unauthenticated", "Authentication is required", 401);
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

  if (!user && deps.accessIdentity) throw new AppError("access_invitation_required", "Accept a Supson invitation before signing in", 403);
  if (!user || (body && (user.passwordHash === accessOnlyPassword || !(await verifySecret(body.password, user.passwordHash))))) {
    throw new AppError("invalid_credentials", "Email or password is incorrect", 401);
  }

  const token = createOpaqueToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
  const [session] = await db
    .insert(sessions)
    .values({
      userId: user.id,
      tokenHash,
      userAgent: c.req.header("User-Agent"),
      ipAddress: c.req.header("X-Forwarded-For"),
      expiresAt
    })
    .returning();

  setCookie(c, deps.config.SESSION_COOKIE_NAME, token, sessionCookieOptions(deps.config));
  await writeAudit(db, {
    actorUserId: user.id,
    action: "LOGIN",
    entityType: "session",
    entityId: session?.id,
    requestId: c.get("requestId")
  });

  return c.json({
    data: {
      user: publicUser(user),
      session: {
        id: session?.id,
        expiresAt
      }
    }
  });
}

export async function handleLogout(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps.db);
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, actor.sessionId));
  deleteCookie(c, deps.config.SESSION_COOKIE_NAME, { path: "/" });
  await writeAudit(db, {
    actorUserId: actor.userId,
    action: "LOGOUT",
    entityType: "session",
    entityId: actor.sessionId,
    requestId: c.get("requestId")
  });

  return c.json({ data: { ok: true } });
}

export async function handleSession(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps.db);
  const [user] = await db.select().from(users).where(eq(users.id, actor.userId)).limit(1);

  return c.json({
    data: {
      user: user ? publicUser(user) : undefined,
      session: {
        id: actor.sessionId
      }
    }
  });
}

export async function handleSessions(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps.db);
  const rows = await db
    .select({
      id: sessions.id,
      userAgent: sessions.userAgent,
      ipAddress: sessions.ipAddress,
      expiresAt: sessions.expiresAt,
      createdAt: sessions.createdAt,
      current: eq(sessions.id, actor.sessionId)
    })
    .from(sessions)
    .where(and(eq(sessions.userId, actor.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.createdAt))
    .limit(100);

  return c.json({ data: rows });
}

export async function handleRevokeSession(c: Context<AppBindings>, deps: AppDependencies) {
  const actor = requireActor(c);
  const db = requireDb(deps.db);
  const sessionId = c.req.param()["id"];
  if (!sessionId) throw new AppError("validation_failed", "Session id is required", 400);

  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, actor.userId), ne(sessions.id, actor.sessionId)));

  await writeAudit(db, {
    actorUserId: actor.userId,
    action: "REVOKE",
    entityType: "session",
    entityId: sessionId,
    requestId: c.get("requestId")
  });

  return c.json({ data: { ok: true } });
}

const accessOnlyPassword = "!cloudflare-access-only";
type NewUser = {email: string; name: string; platformAdmin?: boolean}
  & ({ password: string; accessOnly?: false } | { accessOnly: true; password?: never });
export async function createUser(db: Pick<Database, "insert">, input: NewUser) {
  const [user] = await db
    .insert(users)
    .values({
      email: input.email.toLowerCase(),
      name: input.name,
      passwordHash: input.accessOnly ? accessOnlyPassword : await hashSecret(input.password),
      platformAdmin: input.platformAdmin ?? false
    })
    .returning();

  if (!user) throw new AppError("user_create_failed", "Unable to create user", 500);
  return user;
}

export function invitationUrl(base: string, token: string): string {
  const url = new URL(base);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

export async function handleAcceptInvitation(c: Context<AppBindings>, deps: AppDependencies) {
  const body = await parseJsonBody(c, acceptInvitationSchema);
  if (deps.accessIdentity && body.email !== deps.accessIdentity.email) {
    throw new AppError("invalid_invitation", "Invitation token or email is invalid", 404);
  }
  const db = requireDb(deps.db);
  const tokenHash = await sha256Hex(body.token);

  const accepted = await db.transaction(async (tx) => {
    // Invitation lookup has no selected tenant. Do not carry policy bypass into the grant writes.
    await setRlsContext(tx, { platformAdmin: true, local: true });
    const [invitation] = await tx.select().from(invitations).where(eq(invitations.tokenHash, tokenHash)).limit(1).for("update");
    if (!invitation || invitation.email.toLowerCase() !== body.email) {
      throw new AppError("invalid_invitation", "Invitation token or email is invalid", 404);
    }

    if (invitation.status !== "PENDING" || invitation.acceptedAt || invitation.revokedAt) {
      throw new AppError("invitation_unavailable", "Invitation has already been used or revoked", 409);
    }
    if (invitation.expiresAt <= new Date()) throw new AppError("invitation_expired", "Invitation has expired", 410);

    await setRlsContext(tx, { organizationId: invitation.organizationId, platformAdmin: false, local: true });
    // Serialize invitations from different tenants that target the same global email.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invite-account:${body.email}`}, 0))`);
    const [existingUser] = await tx.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (invitation.targetUserId && existingUser?.id !== invitation.targetUserId) {
      throw new AppError("invitation_target_changed", "The invited account changed; request a new invitation", 409);
    }
    if (existingUser && !deps.accessIdentity) {
      const sessionUserId = await resolveAuthenticatedUserId(c, deps, tx);
      if (sessionUserId !== existingUser.id) {
        throw new AppError("invitation_login_required", "Sign in as the invited account before accepting this invitation", 401);
      }
    }

    // Legacy links don't specify a grant; never make an account or add grants using one.
    if (!invitation.targetEmployeeId && !existingUser) {
      throw new AppError("invitation_reissue_required", "This invitation needs to be replaced by the administrator", 409);
    }
    let user = existingUser;
    if (!user) {
      if (!body.name || (!deps.accessIdentity && !body.password)) {
        throw new AppError("invitation_credentials_required", "Choose a name and a password to activate the invited account", 400);
      }
      user = await createUser(tx, deps.accessIdentity
        ? { email: body.email, name: body.name, accessOnly: true }
        : { email: body.email, name: body.name, password: body.password! });
    }
    const metadata: Record<string, unknown> = {};
    if (invitation.targetEmployeeId) {
      const org = invitation.organizationId;
      const employeeId = invitation.targetEmployeeId;
      const [employee] = await tx.select().from(employees).where(and(
        eq(employees.organizationId, org), eq(employees.id, employeeId), eq(employees.active, false), isNull(employees.userId)
      )).limit(1).for("update");
      if (!employee) throw new AppError("invitation_grant_unavailable", "The reserved employee profile is no longer available", 409);

      const [knownMember] = await tx.select({ id: organizationMemberships.id }).from(organizationMemberships).where(and(
        eq(organizationMemberships.organizationId, org), eq(organizationMemberships.userId, user.id)
      )).limit(1);
      const [knownEmployee] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.organizationId, org), eq(employees.userId, user.id))).limit(1);
      if (knownMember || knownEmployee) throw new AppError("staff_already_linked", "This account already has a profile or membership in this organization", 409);

      const roleAssignments = await tx.select({ id: roles.id, system: roles.system }).from(employeeRoles)
        .innerJoin(roles, and(eq(roles.organizationId, employeeRoles.organizationId), eq(roles.id, employeeRoles.roleId)))
        .where(and(eq(employeeRoles.organizationId, org), eq(employeeRoles.employeeId, employeeId)));
      const locationAssignments = await tx.select({ id: locations.id, active: locations.active }).from(employeeLocations)
        .innerJoin(locations, and(eq(locations.organizationId, employeeLocations.organizationId), eq(locations.id, employeeLocations.locationId)))
        .where(and(eq(employeeLocations.organizationId, org), eq(employeeLocations.employeeId, employeeId)));
      if (!invitation.grantsOwner && (
        !roleAssignments.length || roleAssignments.some((role) => role.system) ||
        !locationAssignments.length || locationAssignments.some((location) => !location.active)
      )) throw new AppError("invitation_grant_unavailable", "The assigned roles or active locations are no longer available", 409);

      const [membership] = await tx.insert(organizationMemberships).values({ organizationId: org, userId: user.id, isOwner: invitation.grantsOwner })
        .onConflictDoNothing().returning({ id: organizationMemberships.id });
      if (!membership) throw new AppError("staff_already_linked", "This account already has a membership in this organization", 409);
      const [linked] = await tx.update(employees).set({ userId: user.id, active: true, updatedAt: new Date(), version: sql`${employees.version} + 1` })
        .where(and(eq(employees.organizationId, org), eq(employees.id, employeeId), eq(employees.active, false), isNull(employees.userId))).returning({ id: employees.id });
      if (!linked) throw new AppError("invitation_grant_unavailable", "The reserved employee profile is no longer available", 409);
      Object.assign(metadata, {
        targetEmployeeId: linked.id,
        membershipId: membership.id,
        isOwner: invitation.grantsOwner,
        roleIds: roleAssignments.map((role) => role.id),
        locationIds: locationAssignments.map((location) => location.id)
      });
    }

    const [consumed] = await tx.update(invitations).set({ status: "ACCEPTED", acceptedAt: new Date() })
      .where(and(eq(invitations.organizationId, invitation.organizationId), eq(invitations.id, invitation.id), eq(invitations.status, "PENDING")))
      .returning({ id: invitations.id });
    if (!consumed) throw new AppError("invitation_unavailable", "Invitation is no longer available", 409);
    await writeAudit(tx, {
      organizationId: invitation.organizationId,
      actorUserId: user.id,
      action: "UPDATE",
      entityType: "invitation",
      entityId: invitation.id,
      requestId: c.get("requestId"),
      metadata
    });
    return user;
  });

  c.header("Cache-Control", "no-store");
  return c.json({ data: { user: publicUser(accepted), accepted: true } });
}

async function resolveAuthenticatedUserId(c: Context<AppBindings>, deps: AppDependencies, db: Pick<Database, "select">) {
  const token = getCookie(c, deps.config.SESSION_COOKIE_NAME) ?? readBearerToken(c.req.header("Authorization"));
  if (!token) return undefined;
  const [session] = await db
    .select({ userId: sessions.userId })
    .from(sessions)
    .where(and(eq(sessions.tokenHash, await sha256Hex(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return session?.userId;
}

function readBearerToken(header: string | undefined): string | undefined {
  if (!header?.startsWith("Bearer ")) return undefined;
  return header.slice("Bearer ".length).trim();
}

export function publicUser(user: typeof users.$inferSelect) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    platformAdmin: user.platformAdmin
  };
}

function requireDb(db: Database | undefined): Database {
  if (!db) throw new AppError("database_unavailable", "Database connection is not configured", 503);
  return db;
}

function requireActor(c: Context<AppBindings>) {
  const actor = c.get("actor");
  if (!actor) throw new AppError("unauthenticated", "Authentication is required", 401);
  return actor;
}
