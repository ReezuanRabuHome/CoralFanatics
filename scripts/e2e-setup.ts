/**
 * Prepares the TEST database for the admin journeys: empties it, loads the TEST seed (with the shop's
 * real photos on the sample corals and products, made into MEDIA_DIR once and reused) and creates
 * known test users. Refuses unless DATABASE_URL names a database ending in _test, and in production.
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run e2e:setup -- --print-audit   (latest 10 audit rows as JSON)
 *   npm run e2e:setup -- --paid-orders   (adds paid orders for the orders journeys to the prepared database, no reset)
 *
 * Two-factor secrets for the test users are written to .e2e/totp.json (gitignored) for the journeys.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { prisma } from "@/lib/db";
import { auth } from "@/modules/auth/auth";
import { mediaStorage } from "@/modules/media/storage";
import type { Role } from "@/modules/auth/permissions";
import { seed } from "../prisma/seed";
import { createPaidOrders } from "./e2e-paid-orders";
import { isMain } from "./cli-args";
import { isTestDatabaseUrl } from "./test-db-guard";

export const E2E_PASSWORD = "correct-horse-battery-1";
const BASE = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

const USERS: { email: string; name: string; role: Role; twoFactor: boolean }[] = [
  { email: "owner@e2e.test", name: "Test Owner", role: "OWNER", twoFactor: true },
  { email: "dev@e2e.test", name: "Test Developer", role: "DEVELOPER", twoFactor: true },
  { email: "staff@e2e.test", name: "Test Staff", role: "STAFF", twoFactor: false },
  { email: "staff2@e2e.test", name: "Second Staff", role: "STAFF", twoFactor: false },
  { email: "newowner@e2e.test", name: "New Owner", role: "OWNER", twoFactor: false },
  { email: "staff3@e2e.test", name: "Third Staff", role: "STAFF", twoFactor: false },
  { email: "staff4@e2e.test", name: "Fourth Staff", role: "STAFF", twoFactor: false },
  { email: "staff5@e2e.test", name: "Fifth Staff", role: "STAFF", twoFactor: false },
  { email: "locked@e2e.test", name: "Locked Staff", role: "STAFF", twoFactor: false },
];

function assertTestDatabase() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing: never run e2e:setup with NODE_ENV=production.");
  if (!isTestDatabaseUrl(process.env.DATABASE_URL)) throw new Error("Refusing: DATABASE_URL must name a database ending in _test.");
}

async function api(path: string, body: unknown, cookie = "") {
  const res = await auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": "127.0.0.9", cookie },
      body: JSON.stringify(body),
    }),
  );
  const set = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null, cookie: [cookie, set].filter(Boolean).join("; ") };
}

async function totpCode(secret: string) {
  const { createHmac } = await import("node:crypto");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export async function main(argv: string[]): Promise<number> {
  assertTestDatabase();
  if (argv.includes("--print-audit")) {
    console.log(JSON.stringify(await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 10 }), null, 2));
    return 0;
  }
  if (argv.includes("--paid-orders")) {
    // One line the journeys read: the order numbers by what each order is for.
    console.log(`PAID_ORDERS ${JSON.stringify(await createPaidOrders())}`);
    return 0;
  }
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'OrderSequence', 'SpecimenSequence')`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  // Codes issued in earlier runs (e.g. FSH for the first unique fish) are spent again from a fresh start.
  await prisma.$executeRawUnsafe(`DELETE FROM "SpecimenSequence" WHERE "prefix" NOT IN ('SPS', 'LPS', 'SFT')`);
  await mediaStorage().delete("uploads"); // photos from earlier runs
  await seed(prisma, { forceTestData: true });

  const ctx = await auth.$context;
  const secrets: Record<string, string> = {};
  for (const u of USERS) {
    const user = await prisma.user.create({ data: { email: u.email, name: u.name, role: u.role, emailVerified: true } });
    await prisma.account.create({ data: { userId: user.id, accountId: user.id, providerId: "credential", password: await ctx.password.hash(E2E_PASSWORD) } });
    if (!u.twoFactor) continue;
    const signedIn = await api("/sign-in/email", { email: u.email, password: E2E_PASSWORD });
    const enabled = await api("/two-factor/enable", { password: E2E_PASSWORD }, signedIn.cookie);
    const secret = new URL(String(enabled.json?.totpURI)).searchParams.get("secret")!;
    const verified = await api("/two-factor/verify-totp", { code: await totpCode(secret) }, enabled.cookie);
    if (verified.status !== 200) throw new Error(`two-factor setup failed for ${u.email}`);
    secrets[u.email] = secret;
  }
  await prisma.session.deleteMany();
  await prisma.loginFailure.deleteMany();
  await prisma.rateLimit.deleteMany();
  mkdirSync(".e2e", { recursive: true });
  writeFileSync(".e2e/totp.json", JSON.stringify({ password: E2E_PASSWORD, secrets }, null, 2));
  const photos = await prisma.productImage.count();
  console.log(`E2E database ready: ${USERS.length} test users, TEST seed loaded with ${photos} shop photos.`);
  return 0;
}

if (isMain("scripts/e2e-setup.ts"))
  main(process.argv.slice(2))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      return 1;
    })
    .then((code) => prisma.$disconnect().then(() => process.exit(code)));
