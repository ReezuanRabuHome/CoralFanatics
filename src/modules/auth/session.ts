import "server-only";
import { headers as requestHeaders } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { env } from "@/env";
import { prisma } from "@/lib/db";
import { auth, MAX_SESSION_AGE_MS } from "./auth";
import { can, DEFAULT_STAFF_TOGGLES, type Permission, type Role, type StaffToggles, type Subject } from "./permissions";

export type Actor = Subject & {
  email: string;
  name: string;
  twoFactorEnabled: boolean;
  twoFactorRequired: boolean;
  sessionId: string;
};

/**
 * The signed-in admin user, or null. Read from the database on every call, so a role change
 * or a disable takes effect on the very next request. Disabled users and sessions older than
 * 7 days (however active) are signed out here.
 */
export async function getActor(h?: Headers): Promise<Actor | null> {
  const session = await auth.api.getSession({ headers: h ?? (await requestHeaders()) });
  if (!session) return null;
  const u = session.user as typeof session.user & { role: Role; status: "ACTIVE" | "DISABLED"; grantedPermissions?: string[]; twoFactorRequired?: boolean };
  if (u.status !== "ACTIVE") {
    await prisma.session.deleteMany({ where: { userId: u.id } });
    return null;
  }
  if (Date.now() - new Date(session.session.createdAt).getTime() > MAX_SESSION_AGE_MS) {
    await prisma.session.deleteMany({ where: { id: session.session.id } });
    return null;
  }
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    status: u.status,
    grantedPermissions: u.grantedPermissions ?? [],
    twoFactorEnabled: Boolean(u.twoFactorEnabled),
    twoFactorRequired: Boolean(u.twoFactorRequired),
    sessionId: session.session.id,
  };
}

/** Owner and Developer always need two-factor login; Staff when the Owner requires it. */
export const needsTwoFactorSetup = (a: Actor) => !a.twoFactorEnabled && (a.role === "OWNER" || a.role === "DEVELOPER" || a.twoFactorRequired);

/** Signed-in admin or redirect to sign-in (or to two-factor setup when it's required and missing). */
export async function requireActor(h?: Headers): Promise<Actor> {
  const actor = await getActor(h);
  if (!actor) redirect("/admin/sign-in");
  if (needsTwoFactorSetup(actor)) redirect("/admin/two-factor/setup");
  return actor;
}

/**
 * For API routes (which can't redirect): the signed-in admin user, or null when signed out or when
 * two-factor setup is required and missing — the same gate `requireActor` applies to pages and actions.
 */
export async function apiActor(req: Request): Promise<Actor | null> {
  const actor = await getActor(req.headers);
  return actor && !needsTwoFactorSetup(actor) ? actor : null;
}

/** True only when the request's Origin header is this site (guards upload routes against other sites). */
export function sameOrigin(req: Request): boolean {
  return req.headers.get("origin") === new URL(env.BETTER_AUTH_URL).origin;
}

export async function getStaffToggles(): Promise<StaffToggles> {
  const row = await prisma.setting.findUnique({ where: { key: "staffPermissions" } });
  return { ...DEFAULT_STAFF_TOGGLES, ...((row?.value as Partial<StaffToggles> | null) ?? {}) };
}

export async function isActorAllowed(actor: Actor, p: Permission): Promise<boolean> {
  return can(actor, p, await getStaffToggles());
}

/** For pages and handlers: refused admin URLs look the same as missing ones (404). */
export async function requirePermission(p: Permission, h?: Headers): Promise<Actor> {
  const actor = await requireActor(h);
  if (!(await isActorAllowed(actor, p))) notFound();
  return actor;
}
