import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { settleBlockRecords } from "@/modules/auth/rate-limit";
import { call, createUser, db, enableTwoFactor, enableTwoFactorWithCodes, PASSWORD, resetData, signIn } from "./helpers";

const WRONG = "wrong-password-123";

// A block's audit row and the Owner's email are written in the background (re-review N5): let them land first.
beforeEach(async () => {
  await settleBlockRecords();
  await resetData();
});
afterAll(() => db.$disconnect());

describe("login limiter", () => {
  test("five wrong passwords block that email from that address, even with the right password", async () => {
    await createUser({ email: "a@example.test" });
    for (let i = 0; i < 5; i++) expect((await signIn("a@example.test", WRONG, "1.1.1.1")).status).toBe(401);
    const blocked = await signIn("a@example.test", undefined, "1.1.1.1");
    expect(blocked.status).toBe(429);
    expect(blocked.json?.message).toBe("Too many attempts. Try again in 15 minutes.");
  });

  test("the same email still signs in from another address", async () => {
    await createUser({ email: "a@example.test" });
    for (let i = 0; i < 5; i++) await signIn("a@example.test", WRONG, "1.1.1.1");
    expect((await signIn("a@example.test", undefined, "2.2.2.2")).status).toBe(200);
  });

  test("email case does not get around the limit", async () => {
    await createUser({ email: "a@example.test" });
    for (let i = 0; i < 5; i++) await signIn(i % 2 ? "A@EXAMPLE.test" : " a@example.test", WRONG, "1.1.1.1");
    expect((await signIn("a@example.test", undefined, "1.1.1.1")).status).toBe(429);
  });

  test("twenty failures across different emails block the address", async () => {
    await createUser({ email: "real@example.test" });
    for (let i = 0; i < 20; i++) await signIn(`nobody${i}@example.test`, WRONG, "3.3.3.3");
    expect((await signIn("real@example.test", undefined, "3.3.3.3")).status).toBe(429);
    expect((await signIn("real@example.test", undefined, "4.4.4.4")).status).toBe(200);
  });

  test("a block writes exactly one audit row", async () => {
    const a = await createUser({ email: "a@example.test" });
    for (let i = 0; i < 7; i++) await signIn("a@example.test", WRONG, "1.1.1.1");
    await settleBlockRecords();
    const rows = await db.auditLog.findMany({ where: { action: "auth.login_blocked" } });
    expect(rows).toHaveLength(1);
    // Re-review N7: the account's id (or, for an unknown email, the masked address), never the typed email.
    expect(rows[0]).toMatchObject({
      actorType: "SYSTEM",
      entityType: "login",
      entityId: a.id,
      ip: "1.1.1.1",
      after: { scope: "pair", account: "a***@example.test" },
    });
    expect(JSON.stringify(rows[0])).not.toContain("a@example.test");
  });

  test("failures older than 15 minutes no longer count", async () => {
    await createUser({ email: "a@example.test" });
    for (let i = 0; i < 5; i++) await signIn("a@example.test", WRONG, "1.1.1.1");
    await db.loginFailure.updateMany({ data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    expect((await signIn("a@example.test", undefined, "1.1.1.1")).status).toBe(200);
  });

  test("a successful sign-in clears that email's failures", async () => {
    await createUser({ email: "a@example.test" });
    for (let i = 0; i < 4; i++) await signIn("a@example.test", WRONG, "1.1.1.1");
    await signIn("a@example.test", undefined, "1.1.1.1");
    for (let i = 0; i < 4; i++) await signIn("a@example.test", WRONG, "1.1.1.1");
    expect((await signIn("a@example.test", undefined, "1.1.1.1")).status).toBe(200);
  });

  test("a wrong two-factor code counts as a failed attempt", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    await enableTwoFactor("owner@example.test");
    await db.loginFailure.deleteMany();
    let blocked = 0;
    for (let i = 0; i < 6; i++) {
      const first = await signIn("owner@example.test", undefined, "5.5.5.5");
      if (first.status === 429) {
        blocked++;
        continue;
      }
      expect(first.json?.twoFactorRedirect).toBe(true);
      const r = await call("/two-factor/verify-totp", { body: { code: "000000" }, cookie: first.cookie, ip: "5.5.5.5" });
      if (r.status === 429) blocked++;
    }
    expect(blocked).toBeGreaterThan(0);
    expect(await db.loginFailure.count({ where: { key: { contains: "owner@example.test" } } })).toBeGreaterThanOrEqual(5);
  });

  test("ten simultaneous wrong passwords: at most five reach the password check", async () => {
    await createUser({ email: "a@example.test" });
    const results = await Promise.all(Array.from({ length: 10 }, () => signIn("a@example.test", WRONG, "6.6.6.6")));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(5);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(5);
    // Across the burst and any later tries, no more than 5 wrong passwords are ever checked in the window.
    let checked = statuses.filter((s) => s === 401).length;
    for (let i = 0; i < 6; i++) if ((await signIn("a@example.test", WRONG, "6.6.6.6")).status === 401) checked++;
    expect(checked).toBe(5);
    expect((await signIn("a@example.test", undefined, "6.6.6.6")).status).toBe(429);
  });

  test("wrong passwords at two-factor setup are limited too", async () => {
    await createUser({ email: "a@example.test" });
    const { cookie } = await signIn("a@example.test", undefined, "7.7.7.7");
    for (let i = 0; i < 5; i++) expect((await call("/two-factor/enable", { body: { password: WRONG }, cookie, ip: "7.7.7.7" })).status).not.toBe(200);
    expect((await call("/two-factor/enable", { body: { password: PASSWORD }, cookie, ip: "7.7.7.7" })).status).toBe(429);
  });

  test("a backup code works once", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    const { backupCodes } = await enableTwoFactorWithCodes("owner@example.test");
    expect(backupCodes).toHaveLength(10);
    const first = await signIn("owner@example.test", undefined, "8.8.8.8");
    expect((await call("/two-factor/verify-backup-code", { body: { code: backupCodes[0] }, cookie: first.cookie, ip: "8.8.8.8" })).status).toBe(200);
    const again = await signIn("owner@example.test", undefined, "8.8.8.8");
    expect((await call("/two-factor/verify-backup-code", { body: { code: backupCodes[0] }, cookie: again.cookie, ip: "8.8.8.8" })).status).toBe(401);
  });

  test("a wrong backup code counts as a failed attempt", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    await enableTwoFactor("owner@example.test");
    await db.loginFailure.deleteMany();
    const first = await signIn("owner@example.test", undefined, "9.9.9.9");
    expect((await call("/two-factor/verify-backup-code", { body: { code: "XXXXX-XXXXX" }, cookie: first.cookie, ip: "9.9.9.9" })).status).toBe(401);
    expect(await db.loginFailure.count({ where: { key: "pair:9.9.9.9|owner@example.test" } })).toBe(1);
  });
});

/** Security review M2: rotating addresses no longer gets around the limits. */
describe("per-email ceiling and /64 keys", () => {
  const ALERT = "sign-in-alert";
  const fromTen = async (email: string, password = WRONG) => {
    for (let i = 0; i < 10; i++) expect((await signIn(email, password, `10.9.${i}.1`)).status, `attempt ${i + 1}`).toBe(401);
  };

  test("ten failures for one email from ten addresses: the next sign-in is refused from anywhere, with the usual words", async () => {
    const staff = await createUser({ email: "staff@example.test" });
    await createUser({ email: "other@example.test" });
    await fromTen("staff@example.test");
    // The right password, from a fresh address: still refused, in the same words as every other limit.
    const blocked = await signIn("staff@example.test", undefined, "10.8.0.1");
    expect([blocked.status, blocked.json?.message]).toEqual([429, "Too many attempts. Try again in 15 minutes."]);
    // Other accounts, and the same address, are unaffected.
    expect((await signIn("other@example.test", undefined, "10.8.0.1")).status).toBe(200);
    await settleBlockRecords();
    const audit = await db.auditLog.findMany({ where: { action: "auth.login_blocked" } });
    expect(audit.map((a) => [a.entityId, (a.after as { scope: string }).scope])).toEqual([[staff.id, "email"]]);
  });

  test("the ceiling lifts once the failures are older than 15 minutes", async () => {
    await createUser({ email: "staff@example.test" });
    await fromTen("staff@example.test");
    await db.loginFailure.updateMany({ data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    expect((await signIn("staff@example.test", undefined, "10.8.0.1")).status).toBe(200);
  });

  test("an unknown email behaves exactly the same, and no email is sent for it", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    await fromTen("nobody@example.test");
    const blocked = await signIn("nobody@example.test", WRONG, "10.8.0.1");
    expect([blocked.status, blocked.json?.message]).toEqual([429, "Too many attempts. Try again in 15 minutes."]);
    await settleBlockRecords();
    expect(await db.emailOutbox.count()).toBe(0);
    const audit = await db.auditLog.findMany({ where: { action: "auth.login_blocked" } });
    expect(audit.map((a) => a.entityId)).toEqual(["n***@example.test"]);
  });

  test("a blocked request doesn't wait for the Owner's email (re-review N5)", async () => {
    const { Client } = await import("pg");
    await createUser({ email: "owner@example.test", role: "OWNER" });
    const staff = await createUser({ email: "staff@example.test" });
    await fromTen("staff@example.test");
    // Something holds the alert's lock for this account: the email can't be queued until it lets go.
    const other = new Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    await other.query("SELECT pg_advisory_lock(50020, hashtext($1))", [staff.id]);
    try {
      const answer = await Promise.race([
        signIn("staff@example.test", WRONG, "10.3.3.3").then((r) => r.status),
        new Promise((r) => setTimeout(() => r("still waiting"), 4_000)),
      ]);
      expect(answer).toBe(429);
      expect(await db.emailOutbox.count()).toBe(0);
    } finally {
      await other.end();
    }
    await settleBlockRecords();
    expect(await db.emailOutbox.count({ where: { template: ALERT } })).toBe(1);
  });

  test("the first block emails the Owner once (masked address, role), at most once an hour per account", async () => {
    const owner = await createUser({ email: "owner@example.test", role: "OWNER" });
    await createUser({ email: "second.owner@example.test", role: "OWNER" });
    await createUser({ email: "gone@example.test", role: "OWNER", status: "DISABLED" });
    await createUser({ email: "staff@example.test" });
    await fromTen("staff@example.test");
    for (let i = 0; i < 3; i++) expect((await signIn("staff@example.test", WRONG, `10.7.${i}.1`)).status).toBe(429);
    await settleBlockRecords();
    const rows = await db.emailOutbox.findMany({ where: { template: ALERT }, orderBy: { to: "asc" } });
    // Every active Owner, nobody else.
    expect(rows.map((r) => r.to)).toEqual(["owner@example.test", "second.owner@example.test"]);
    expect(rows[0]!.payload).toMatchObject({ role: "Staff", account: "s***@example.test", failures: 10, minutes: 15 });
    expect(JSON.stringify(rows[0]!.payload)).not.toContain("staff@example.test");

    // Still blocked within the hour: no second email.
    await db.loginFailure.updateMany({ data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    await fromTen("staff@example.test");
    expect((await signIn("staff@example.test", WRONG, "10.6.0.1")).status).toBe(429);
    await settleBlockRecords();
    expect(await db.emailOutbox.count({ where: { template: ALERT } })).toBe(2);

    // An hour on, a new block emails again.
    await db.auditLog.updateMany({ where: { action: "auth.sign_in_alert" }, data: { createdAt: new Date(Date.now() - 61 * 60_000) } });
    await db.loginFailure.updateMany({ data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    await fromTen("staff@example.test");
    expect((await signIn("staff@example.test", WRONG, "10.5.0.1")).status).toBe(429);
    await settleBlockRecords();
    expect(await db.emailOutbox.count({ where: { template: ALERT } })).toBe(4);
    expect(owner.id).toBeTruthy();
  });

  test("two blocked requests at once queue the Owner's email only once", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    await createUser({ email: "staff@example.test" });
    await fromTen("staff@example.test");
    const r = await Promise.all(Array.from({ length: 4 }, (_, i) => signIn("staff@example.test", WRONG, `10.4.${i}.1`)));
    expect(r.map((x) => x.status)).toEqual([429, 429, 429, 429]);
    await settleBlockRecords();
    expect(await db.emailOutbox.count({ where: { template: ALERT } })).toBe(1);
  });

  test("addresses rotated inside one IPv6 /64 count as one address", async () => {
    await createUser({ email: "staff@example.test" });
    for (let i = 1; i <= 5; i++) expect((await signIn("staff@example.test", WRONG, `2001:db8:1:2::${i.toString(16)}`)).status).toBe(401);
    expect((await signIn("staff@example.test", undefined, "2001:db8:1:2:ffff:ffff:ffff:fff0")).status).toBe(429);
    // The next /64 is someone else.
    expect((await signIn("staff@example.test", undefined, "2001:db8:1:3::1")).status).toBe(200);
    expect(await db.loginFailure.count({ where: { key: "pair:2001:db8:1:2::/64|staff@example.test" } })).toBe(5);
  });
});
