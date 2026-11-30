import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { call, createUser, db, enableTwoFactor, enableTwoFactorWithCodes, PASSWORD, resetData, signIn } from "./helpers";

const WRONG = "wrong-password-123";

beforeEach(() => resetData());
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
    await createUser({ email: "a@example.test" });
    for (let i = 0; i < 7; i++) await signIn("a@example.test", WRONG, "1.1.1.1");
    const rows = await db.auditLog.findMany({ where: { action: "auth.login_blocked" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "SYSTEM", entityType: "login", ip: "1.1.1.1" });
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
