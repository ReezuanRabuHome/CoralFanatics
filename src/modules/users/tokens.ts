import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { env } from "@/env";
import { auth } from "@/modules/auth/auth";
import type { Role } from "@/modules/auth/permissions";
import { normaliseEmail } from "@/modules/auth/rate-limit";

/**
 * One-time invite and password-reset links. Only the SHA-256 of a token is stored, so a database
 * leak doesn't leak working links. Permission checks happen in the caller (users service, CLI).
 */
export const INVITE_HOURS = 72;
export const RESET_HOURS = 2;
const HOUR = 3_600_000;

type Kind = "INVITE" | "PASSWORD_RESET";

/** A refusal with a message that is safe to show the person. */
export class TokenError extends Error {}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const linkFor = (kind: Kind, token: string) => `${env.BETTER_AUTH_URL.replace(/\/$/, "")}/admin/${kind === "INVITE" ? "invite" : "reset"}/${token}`;

const password = z.string().min(12, "Use at least 12 characters for the password.").max(128, "Use at most 128 characters for the password.");

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new TokenError(r.error.issues[0]!.message);
  return r.data;
}

function validEmail(raw: string): string {
  const email = normaliseEmail(raw);
  if (!email || !z.email().safeParse(email).success) throw new TokenError("Enter a valid email address.");
  return email;
}

async function issue(data: { kind: Kind; email: string; role?: Role; userId?: string; createdById: string | null }, hours: number) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + hours * HOUR);
  await prisma.userToken.create({ data: { ...data, tokenHash: hashToken(token), expiresAt } });
  const url = linkFor(data.kind, token);
  if (env.NODE_ENV === "development") console.info(`[${data.kind === "INVITE" ? "invite" : "reset"} link for ${data.email}] ${url}`);
  return { url, expiresAt };
}

/** Finds an open token of this kind or throws the reason it can't be used. */
async function openToken(token: string, kind: Kind) {
  const row = await prisma.userToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.kind !== kind) throw new TokenError("This link isn't valid.");
  if (row.revokedAt) throw new TokenError("This link was revoked.");
  if (row.usedAt) throw new TokenError("This link has already been used.");
  if (row.expiresAt.getTime() <= Date.now()) throw new TokenError("This link has expired.");
  return row;
}

export async function createInvite(input: { email: string; role: Role; createdById: string | null }): Promise<{ url: string; expiresAt: Date }> {
  const email = validEmail(input.email);
  if (await prisma.user.findUnique({ where: { email } })) throw new TokenError("An account with this email already exists.");
  await prisma.userToken.updateMany({ where: { email, kind: "INVITE", usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  return issue({ kind: "INVITE", email, role: input.role, createdById: input.createdById }, INVITE_HOURS);
}

export async function acceptInvite(input: { token: string; name: string; password: string }): Promise<{ userId: string }> {
  const row = await openToken(input.token, "INVITE");
  const name = check(z.string().trim().min(1, "Enter your name.").max(100, "Use a shorter name."), input.name);
  const pw = check(password, input.password);
  const hash = await (await auth.$context).password.hash(pw);
  return prisma.$transaction(async (tx) => {
    // Claim the token first, so two simultaneous accepts can't both succeed.
    const claimed = await tx.userToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new TokenError("This link has already been used.");
    if (await tx.user.findUnique({ where: { email: row.email } })) throw new TokenError("An account with this email already exists.");
    const user = await tx.user.create({ data: { email: row.email, name, role: row.role ?? "STAFF", emailVerified: true } });
    await tx.account.create({ data: { userId: user.id, accountId: user.id, providerId: "credential", password: hash } });
    await tx.userToken.update({ where: { id: row.id }, data: { userId: user.id } });
    return { userId: user.id };
  });
}

export async function revokeInvite(id: string): Promise<void> {
  await prisma.userToken.updateMany({ where: { id, kind: "INVITE", usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function createResetLink(input: { userId: string; createdById: string | null }): Promise<{ url: string; expiresAt: Date }> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: input.userId } });
  await prisma.userToken.updateMany({ where: { userId: user.id, kind: "PASSWORD_RESET", usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  return issue({ kind: "PASSWORD_RESET", email: user.email, userId: user.id, createdById: input.createdById }, RESET_HOURS);
}

/** Sets the new password and signs the user out everywhere. Two-factor login is left as it was. */
export async function consumeResetLink(input: { token: string; password: string }): Promise<void> {
  const row = await openToken(input.token, "PASSWORD_RESET");
  const pw = check(password, input.password);
  const hash = await (await auth.$context).password.hash(pw);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.userToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new TokenError("This link has already been used.");
    const userId = row.userId!;
    const updated = await tx.account.updateMany({ where: { userId, providerId: "credential" }, data: { password: hash } });
    if (updated.count === 0) await tx.account.create({ data: { userId, accountId: userId, providerId: "credential", password: hash } });
    await tx.session.deleteMany({ where: { userId } });
  });
}

/** Who an open link is for (for the page heading), or null if it can't be used. */
export async function peekToken(token: string, kind: Kind): Promise<{ email: string; role?: Role } | null> {
  try {
    const row = await openToken(token, kind);
    return row.role ? { email: row.email, role: row.role } : { email: row.email };
  } catch {
    return null;
  }
}
