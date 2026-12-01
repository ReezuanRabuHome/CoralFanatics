import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { getActor } from "@/modules/auth/session";
import { call, createUser, db, enableTwoFactor, headersFor, PASSWORD, resetData, signIn, totp } from "./helpers";

beforeEach(() => resetData());
afterAll(() => db.$disconnect());

describe("sign-in", () => {
  test("sign-up is disabled", async () => {
    const r = await call("/sign-up/email", { body: { email: "new@example.test", password: "a-long-password-1", name: "New" } });
    expect(r.status).not.toBe(200);
    expect(await db.user.count()).toBe(0);
  });

  test("an active user signs in with the right password", async () => {
    await createUser({ email: "staff@example.test" });
    const r = await signIn("staff@example.test");
    expect(r.status).toBe(200);
    expect(r.cookie).toContain("session_token");
  });

  test("a wrong password is refused", async () => {
    await createUser({ email: "staff@example.test" });
    expect((await signIn("staff@example.test", "wrong-password-123")).status).toBe(401);
  });

  test("disabled user cannot sign in; only someone with the right password learns the account is disabled", async () => {
    await createUser({ email: "gone@example.test", status: "DISABLED" });
    const r = await signIn("gone@example.test");
    expect(r.status).toBe(403);
    expect(r.json?.message).toBe("This account is disabled.");
    expect(await db.session.count()).toBe(0);
    // Security review L3: a wrong password gets exactly what a wrong password on an active account, or an unknown
    // email, gets, and it counts towards the limits like any wrong password.
    await createUser({ email: "here@example.test" });
    const disabled = await signIn("gone@example.test", "wrong-password-123", "10.3.0.1");
    const active = await signIn("here@example.test", "wrong-password-123", "10.3.0.2");
    const unknown = await signIn("nobody@example.test", "wrong-password-123", "10.3.0.3");
    expect([disabled.status, disabled.json]).toEqual([active.status, active.json]);
    expect([unknown.status, unknown.json]).toEqual([active.status, active.json]);
    expect(active.json).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(await db.loginFailure.count({ where: { key: "pair:10.3.0.1|gone@example.test" } })).toBe(1);
    // Re-review N1: an oversize or non-string password is answered by Better Auth itself, as for anyone.
    for (const password of ["x".repeat(129), 12345, null] as unknown as string[]) {
      const off = await signIn("gone@example.test", password, "10.3.1.1");
      const none = await signIn("nobody@example.test", password, "10.3.1.2");
      expect([off.status, off.json?.code], String(password).slice(0, 10)).toEqual([none.status, none.json?.code]);
      expect(off.status).not.toBe(403);
    }
    expect(await db.session.count()).toBe(0);
  });

  test("email is case-insensitive and trimmed at sign-in", async () => {
    await createUser({ email: "staff@example.test" });
    expect((await signIn(" Staff@Example.TEST ")).status).toBe(200);
  });

  test("successful sign-in records lastLoginAt", async () => {
    const u = await createUser({ email: "staff@example.test" });
    await signIn("staff@example.test");
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).lastLoginAt).not.toBeNull();
  });
});

describe("two-factor sign-in", () => {
  test("the password step alone gives no session; the code completes the sign-in", async () => {
    const u = await createUser({ email: "owner@example.test", role: "OWNER" });
    const secret = await enableTwoFactor("owner@example.test");
    await db.session.deleteMany();
    await db.user.update({ where: { id: u.id }, data: { lastLoginAt: null } });
    const first = await signIn("owner@example.test");
    expect(first.json?.twoFactorRedirect).toBe(true);
    expect(await getActor(headersFor(first.cookie))).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).lastLoginAt).toBeNull();
    const done = await call("/two-factor/verify-totp", { body: { code: totp(secret) }, cookie: first.cookie });
    expect(done.status).toBe(200);
    expect((await getActor(headersFor(done.cookie)))?.email).toBe("owner@example.test");
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).lastLoginAt).not.toBeNull();
  });

  test("trust-this-device is ignored, so the code is asked at every sign-in", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    const secret = await enableTwoFactor("owner@example.test");
    const first = await signIn("owner@example.test");
    const done = await call("/two-factor/verify-totp", { body: { code: totp(secret), trustDevice: true }, cookie: first.cookie });
    const again = await signIn(
      "owner@example.test",
      undefined,
      undefined,
      done.cookie
        .split("; ")
        .filter((c) => !c.includes("session"))
        .join("; "),
    );
    expect(again.json?.twoFactorRedirect).toBe(true);
  });
});

describe("no self-promotion", () => {
  const attempts: [string, unknown][] = [
    ["role", "OWNER"],
    ["status", "ACTIVE"],
    ["grantedPermissions", ["users.manage"]],
    ["twoFactorRequired", false],
    ["lastLoginAt", "2020-01-01T00:00:00Z"],
    ["name", "Test Owner"],
  ];
  for (const [field, value] of attempts) {
    test(`user cannot set their own ${field} via update-user`, async () => {
      const u = await createUser({ email: "staff@example.test" });
      const { cookie } = await signIn("staff@example.test");
      const before = await db.user.findUniqueOrThrow({ where: { id: u.id } });
      const r = await call("/update-user", { body: { [field]: value }, cookie });
      expect(r.status).not.toBe(200);
      expect(await db.user.findUniqueOrThrow({ where: { id: u.id } })).toEqual(before);
    });
  }
});

describe("only the endpoints the admin uses are open", () => {
  const closed = [
    "/update-user",
    "/change-password",
    "/change-email",
    "/delete-user",
    "/verify-password",
    "/request-password-reset",
    "/reset-password",
    "/two-factor/get-totp-uri",
    "/two-factor/generate-backup-codes",
    "/two-factor/disable",
    "/two-factor/send-otp",
    "/list-sessions",
    "/revoke-sessions",
  ];
  test("unused Better Auth endpoints answer 404 even when signed in", async () => {
    await createUser({ email: "staff@example.test" });
    const { cookie } = await signIn("staff@example.test");
    for (const path of closed) {
      const r = await call(path, { body: { password: PASSWORD, currentPassword: PASSWORD, newPassword: "another-long-password-1" }, cookie });
      expect([path, r.status]).toEqual([path, 404]);
    }
  });

  test("the endpoints the admin uses still work", async () => {
    await createUser({ email: "staff@example.test" });
    const { cookie } = await signIn("staff@example.test");
    expect((await call("/get-session", { cookie })).status).toBe(200);
    expect((await call("/sign-out", { body: {}, cookie })).status).toBe(200);
  });
});

describe("Better Auth endpoints honour our session rules", () => {
  test("a disabled user's live session can't start two-factor setup", async () => {
    const u = await createUser({ email: "staff@example.test" });
    const { cookie } = await signIn("staff@example.test");
    await db.user.update({ where: { id: u.id }, data: { status: "DISABLED" } });
    const r = await call("/two-factor/enable", { body: { password: PASSWORD }, cookie });
    expect(r.status).toBe(401);
    expect(await db.twoFactor.count()).toBe(0);
  });

  test("a session older than 7 days can't start two-factor setup", async () => {
    await createUser({ email: "staff@example.test" });
    const { cookie } = await signIn("staff@example.test");
    await db.session.updateMany({ data: { createdAt: new Date(Date.now() - 8 * 86_400_000), expiresAt: new Date(Date.now() + 3_600_000) } });
    const r = await call("/two-factor/enable", { body: { password: PASSWORD }, cookie });
    expect(r.status).toBe(401);
    expect(await db.twoFactor.count()).toBe(0);
  });
});

describe("sessions", () => {
  test("getActor returns the signed-in user with role and status", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    const { cookie } = await signIn("owner@example.test");
    const actor = await getActor(headersFor(cookie));
    expect(actor).toMatchObject({ email: "owner@example.test", role: "OWNER", status: "ACTIVE", grantedPermissions: [] });
  });

  test("getActor is null without a session", async () => {
    expect(await getActor(new Headers())).toBeNull();
  });

  test("sessions expire after 12 hours idle", async () => {
    await createUser({ email: "staff@example.test" });
    await signIn("staff@example.test");
    const s = await db.session.findFirstOrThrow();
    const hours = (s.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);
  });

  test("a session older than 7 days is refused and deleted even if not idle", async () => {
    await createUser({ email: "staff@example.test" });
    const { cookie } = await signIn("staff@example.test");
    await db.session.updateMany({ data: { createdAt: new Date(Date.now() - 8 * 86_400_000), expiresAt: new Date(Date.now() + 3_600_000) } });
    expect(await getActor(headersFor(cookie))).toBeNull();
    expect(await db.session.count()).toBe(0);
  });

  test("a user disabled after signing in is refused on the next request", async () => {
    const u = await createUser({ email: "staff@example.test" });
    const { cookie } = await signIn("staff@example.test");
    await db.user.update({ where: { id: u.id }, data: { status: "DISABLED" } });
    expect(await getActor(headersFor(cookie))).toBeNull();
    expect(await db.session.count()).toBe(0);
  });
});
