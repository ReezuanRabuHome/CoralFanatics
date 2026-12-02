import { createPrisma } from "@/lib/db";
import type { PrismaClient } from "@/generated/prisma/client";
import { foundingOutletsSql } from "../../prisma/founding-outlets";
export { CHANGI_ROAD, YISHUN } from "../../prisma/founding-outlets";
import { CHANGI, YISHUN as YISHUN_OUTLET } from "../unit/outlet-fixtures";
/** The founding outlets' opening hours (the outlets migration's), for collection days and windows. */
export const CHANGI_HOURS = CHANGI.hours;
export const YISHUN_HOURS = YISHUN_OUTLET.hours;

export const db: PrismaClient = createPrisma(process.env.DATABASE_URL_TEST);

/** Empties every table, keeping only the sequence rows the migrations created (reset to their start), and puts back the founding outlets. */
export async function resetData(client: PrismaClient = db): Promise<void> {
  const rows = await client.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'OrderSequence', 'SpecimenSequence')`;
  if (rows.length) await client.$executeRawUnsafe(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await client.$executeRawUnsafe(`UPDATE "OrderSequence" SET "nextValue" = 10001`);
  await client.$executeRawUnsafe(`DELETE FROM "SpecimenSequence" WHERE "prefix" NOT IN ('SPS', 'LPS', 'SFT')`);
  await client.$executeRawUnsafe(`UPDATE "SpecimenSequence" SET "nextValue" = 1`);
  await client.$executeRawUnsafe(foundingOutletsSql());
}

// ── Auth helpers ──
import { createHmac } from "node:crypto";
import { auth } from "@/modules/auth/auth";
import type { Role } from "@/modules/auth/permissions";

export const PASSWORD = "correct-horse-battery-1";
const BASE = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

export async function createUser(opts: { email: string; role?: Role; status?: "ACTIVE" | "DISABLED"; password?: string; name?: string }) {
  const ctx = await auth.$context;
  const user = await db.user.create({
    data: { email: opts.email, name: opts.name ?? opts.email.split("@")[0]!, role: opts.role ?? "STAFF", status: opts.status ?? "ACTIVE", emailVerified: true },
  });
  await db.account.create({
    data: { userId: user.id, accountId: user.id, providerId: "credential", password: await ctx.password.hash(opts.password ?? PASSWORD) },
  });
  return user;
}

/** Merges Set-Cookie headers into a Cookie header value. */
function mergeCookies(existing: string, res: Response): string {
  const jar = new Map(existing ? existing.split("; ").map((c) => c.split("=") as [string, string]) : []);
  for (const raw of res.headers.getSetCookie()) {
    const [pair] = raw.split(";");
    const i = pair!.indexOf("=");
    const name = pair!.slice(0, i);
    const value = pair!.slice(i + 1);
    if (value === "" || /max-age=0/i.test(raw)) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** Calls the Better Auth handler like a browser would. */
export async function call(path: string, opts: { body?: unknown; cookie?: string; ip?: string; method?: string } = {}) {
  const res = await auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: {
        "content-type": "application/json",
        origin: BASE,
        "x-forwarded-for": opts.ip ?? "10.0.0.1",
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json: json as Record<string, unknown> | null, cookie: mergeCookies(opts.cookie ?? "", res) };
}

export const signIn = (email: string, password = PASSWORD, ip?: string, cookie?: string) => call("/sign-in/email", { body: { email, password }, ip, cookie });

export const headersFor = (cookie: string) => new Headers({ cookie, "x-forwarded-for": "10.0.0.1" });

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s). */
export function totp(secretBase32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secretBase32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Signs in, enables two-factor through the real endpoints and returns the TOTP secret. */
export async function enableTwoFactorWithCodes(email: string): Promise<{ secret: string; backupCodes: string[] }> {
  const { cookie } = await signIn(email);
  const enabled = await call("/two-factor/enable", { body: { password: PASSWORD }, cookie });
  const secret = new URL(String(enabled.json?.totpURI)).searchParams.get("secret")!;
  const verified = await call("/two-factor/verify-totp", { body: { code: totp(secret) }, cookie: enabled.cookie });
  if (verified.status !== 200) throw new Error(`could not enable two-factor: ${JSON.stringify(verified.json)}`);
  return { secret, backupCodes: enabled.json?.backupCodes as string[] };
}

export const enableTwoFactor = async (email: string): Promise<string> => (await enableTwoFactorWithCodes(email)).secret;

/** The signed-in admin a service sees, built straight from a user row (no session needed). */
export const actorOf = (
  u: { id: string; email: string; name: string; role: Role; status: "ACTIVE" | "DISABLED"; grantedPermissions: string[] },
  extra: Partial<import("@/modules/auth/session").Actor> = {},
): import("@/modules/auth/session").Actor => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  status: u.status,
  grantedPermissions: u.grantedPermissions,
  twoFactorEnabled: true,
  twoFactorRequired: false,
  sessionId: "test",
  ...extra,
});
