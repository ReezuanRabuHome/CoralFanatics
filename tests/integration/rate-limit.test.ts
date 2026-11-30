import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { call, createUser, db, enableTwoFactor, resetData, signIn } from "./helpers";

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
});
