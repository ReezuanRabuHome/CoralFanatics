import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import { can, canManageUser, type Role, type UserAction } from "@/modules/auth/permissions";
import type { Actor } from "@/modules/auth/session";
import { createInvite, createResetLink, revokeInvite as revokeInviteToken, TokenError } from "./tokens";

/**
 * User management (Users & roles). Every function takes the acting user explicitly and checks
 * permission and the ownership rules itself, so a request that bypasses the UI gets the same answer.
 * Rule refusals come back as { ok: false, error } with a message safe to show; they never throw.
 */
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

const ROLES = ["OWNER", "DEVELOPER", "STAFF"] as const;
const id = z.string().min(1).max(100);
const schemas = {
  invite: z.object({ email: z.string().max(254), role: z.enum(ROLES, "Choose a role.") }),
  revokeInvite: z.object({ inviteId: id }),
  changeRole: z.object({ userId: id, role: z.enum(ROLES, "Choose a role.") }),
  setStatus: z.object({ userId: id, status: z.enum(["ACTIVE", "DISABLED"]) }),
  setRequired: z.object({ userId: id, required: z.boolean() }),
  target: z.object({ userId: id }),
  grant: z.object({ userId: id, granted: z.boolean() }),
};

class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message);
};

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  return r.success ? r.data : refuse(r.error.issues[0]?.message ?? "That request isn't valid.");
}

/** Runs a rule-checked change; refusals become { ok: false }. */
async function run<T extends object>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    if (e instanceof Refusal || e instanceof TokenError) return { ok: false, error: e.message };
    throw e;
  }
}

type Tx = Prisma.TransactionClient;

/** Locks the active Owner rows for the rest of the transaction, so two Owners can't remove each other at once. */
async function activeOwnerCount(tx: Tx): Promise<number> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE role = 'OWNER' AND status = 'ACTIVE' FOR UPDATE`;
  return rows.length;
}

/**
 * Open links must not outlive a change of role or access: revokes the person's own reset links and
 * every invite or reset link they created (they may no longer be allowed to issue them).
 */
async function revokeLinksTouching(tx: Tx, userId: string, opts: { ownResets: boolean }) {
  await tx.userToken.updateMany({
    where: { usedAt: null, revokedAt: null, OR: [{ createdById: userId }, ...(opts.ownResets ? [{ userId, kind: "PASSWORD_RESET" as const }] : [])] },
    data: { revokedAt: new Date() },
  });
}

async function loadTarget(tx: Tx, userId: string) {
  return (await tx.user.findUnique({ where: { id: userId } })) ?? refuse("That user no longer exists.");
}

function allow(actor: Actor, action: UserAction, target: { id?: string; role: Role }, ctx: { newRole?: Role; activeOwnerCount: number }) {
  const r = canManageUser(actor, action, target, ctx);
  if (!r.ok) refuse(r.reason);
}

const audit = (tx: Tx, actor: Actor, action: string, entityType: string, entityId: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType, entityId, before, after }, tx);

export function inviteUser(actor: Actor, input: unknown): Promise<Result<{ url: string; expiresAt: Date }>> {
  return run(async () => {
    const { email, role } = parse(schemas.invite, input);
    allow(actor, "invite", { role }, { activeOwnerCount: await prisma.$transaction(activeOwnerCount) });
    const link = await createInvite({ email, role, createdById: actor.id });
    const stored = email.trim().toLowerCase();
    await audit(prisma, actor, "user.invited", "invite", stored, undefined, { email: stored, role });
    return link;
  });
}

export function revokeInvite(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const { inviteId } = parse(schemas.revokeInvite, input);
    const invite = (await prisma.userToken.findFirst({ where: { id: inviteId, kind: "INVITE" } })) ?? refuse("That invite no longer exists.");
    allow(actor, "revokeInvite", { role: invite.role ?? "STAFF" }, { activeOwnerCount: await prisma.$transaction(activeOwnerCount) });
    await revokeInviteToken(invite.id);
    await audit(prisma, actor, "user.invite_revoked", "invite", invite.email, undefined, { email: invite.email, role: invite.role });
    return {};
  });
}

export function changeRole(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const { userId, role } = parse(schemas.changeRole, input);
    return prisma.$transaction(async (tx) => {
      const owners = await activeOwnerCount(tx);
      const target = await loadTarget(tx, userId);
      allow(actor, "changeRole", target, { newRole: role, activeOwnerCount: owners });
      if (target.role === role) return {};
      // Grants belong to the Developer role only, so any role change clears them.
      await tx.user.update({ where: { id: userId }, data: { role, grantedPermissions: [] } });
      await revokeLinksTouching(tx, userId, { ownResets: true });
      await audit(tx, actor, "user.role_changed", "user", userId, { role: target.role }, { role });
      return {};
    });
  });
}

export function setUserStatus(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const { userId, status } = parse(schemas.setStatus, input);
    return prisma.$transaction(async (tx) => {
      const owners = await activeOwnerCount(tx);
      const target = await loadTarget(tx, userId);
      allow(actor, status === "DISABLED" ? "disable" : "enable", target, { activeOwnerCount: owners });
      if (target.status === status) return {};
      await tx.user.update({ where: { id: userId }, data: { status } });
      if (status === "DISABLED") {
        await tx.session.deleteMany({ where: { userId } });
        await revokeLinksTouching(tx, userId, { ownResets: true });
      }
      await audit(tx, actor, status === "DISABLED" ? "user.disabled" : "user.enabled", "user", userId, { status: target.status }, { status });
      return {};
    });
  });
}

export function setTwoFactorRequired(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const { userId, required } = parse(schemas.setRequired, input);
    return prisma.$transaction(async (tx) => {
      const target = await loadTarget(tx, userId);
      allow(actor, "requireTwoFactor", target, { activeOwnerCount: await activeOwnerCount(tx) });
      await tx.user.update({ where: { id: userId }, data: { twoFactorRequired: required } });
      await audit(
        tx,
        actor,
        "user.two_factor_required_changed",
        "user",
        userId,
        { twoFactorRequired: target.twoFactorRequired },
        { twoFactorRequired: required },
      );
      return {};
    });
  });
}

export function generateResetLink(actor: Actor, input: unknown): Promise<Result<{ url: string; expiresAt: Date }>> {
  return run(async () => {
    const { userId } = parse(schemas.target, input);
    const target = await prisma.$transaction(async (tx) => {
      const t = await loadTarget(tx, userId);
      allow(actor, "resetLink", t, { activeOwnerCount: await activeOwnerCount(tx) });
      return t;
    });
    const link = await createResetLink({ userId: target.id, createdById: actor.id });
    await audit(prisma, actor, "user.reset_link_created", "user", target.id, undefined, { expiresAt: link.expiresAt.toISOString() });
    return link;
  });
}

export function clearTwoFactor(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const { userId } = parse(schemas.target, input);
    return prisma.$transaction(async (tx) => {
      const target = await loadTarget(tx, userId);
      allow(actor, "clearTwoFactor", target, { activeOwnerCount: await activeOwnerCount(tx) });
      await tx.user.update({ where: { id: userId }, data: { twoFactorEnabled: false } });
      await tx.twoFactor.deleteMany({ where: { userId } });
      await tx.session.deleteMany({ where: { userId } });
      await audit(tx, actor, "user.two_factor_cleared", "user", userId, { twoFactorEnabled: target.twoFactorEnabled }, { twoFactorEnabled: false });
      return {};
    });
  });
}

/** Owner only: lets a Developer manage Staff accounts (Deliverable 6 §10 "can be granted"). */
export function setUsersGrant(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const { userId, granted } = parse(schemas.grant, input);
    if (actor.role !== "OWNER" || !can(actor, "users.manage")) refuse("Only an Owner can change what a Developer may do.");
    return prisma.$transaction(async (tx) => {
      const target = await loadTarget(tx, userId);
      if (target.role !== "DEVELOPER") refuse("Only a Developer can be given user management.");
      const next = granted ? ["users.manage"] : [];
      await tx.user.update({ where: { id: userId }, data: { grantedPermissions: next } });
      if (!granted) await revokeLinksTouching(tx, userId, { ownResets: false });
      await audit(tx, actor, "user.grant_changed", "user", userId, { grantedPermissions: target.grantedPermissions }, { grantedPermissions: next });
      return {};
    });
  });
}

const ACTIONS: UserAction[] = ["changeRole", "disable", "enable", "resetLink", "clearTwoFactor", "requireTwoFactor"];

export type UserRow = {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: "ACTIVE" | "DISABLED";
  twoFactorEnabled: boolean;
  twoFactorRequired: boolean;
  grantedPermissions: string[];
  lastLoginAt: Date | null;
  allowed: Record<UserAction, boolean> & { grant: boolean };
};
export type InviteRow = { id: string; email: string; role: Role | null; expiresAt: Date; createdAt: Date; allowedRevoke: boolean };

export function listUsers(actor: Actor): Promise<Result<{ users: UserRow[]; invites: InviteRow[] }>> {
  return run(async () => {
    if (!can(actor, "users.manage")) refuse("You don't have permission to manage users.");
    const [users, invites, owners] = await Promise.all([
      prisma.user.findMany({
        orderBy: [{ role: "asc" }, { name: "asc" }],
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          twoFactorEnabled: true,
          twoFactorRequired: true,
          grantedPermissions: true,
          lastLoginAt: true,
        },
      }),
      prisma.userToken.findMany({
        where: { kind: "INVITE", usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      }),
      prisma.user.count({ where: { role: "OWNER", status: "ACTIVE" } }),
    ]);
    const ctx = { activeOwnerCount: owners };
    return {
      users: users.map((u) => {
        const allowed = Object.fromEntries(ACTIONS.map((a) => [a, canManageUser(actor, a, u, ctx).ok])) as Record<UserAction, boolean>;
        allowed.invite = false;
        allowed.revokeInvite = false;
        return { ...u, allowed: { ...allowed, grant: actor.role === "OWNER" && u.role === "DEVELOPER" } };
      }),
      invites: invites.map((i) => ({ ...i, allowedRevoke: canManageUser(actor, "revokeInvite", { role: i.role ?? "STAFF" }, ctx).ok })),
    };
  });
}
