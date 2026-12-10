import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { acceptInvite, consumeResetLink, createInvite, createResetLink, peekToken, revokeInvite } from "@/modules/users/tokens";
import { main as createOwner } from "../../scripts/admin-create-owner";
import { main as resetPassword } from "../../scripts/admin-reset-password";
import { main as resetTwoFactor } from "../../scripts/admin-reset-two-factor";
import { createUser, db, enableTwoFactor, resetData, signIn } from "./helpers";

const NEW_PASSWORD = "a-brand-new-password-9";
const tokenOf = (url: string) => url.split("/").pop()!;

beforeEach(() => resetData());
afterAll(() => db.$disconnect());

describe("invites", () => {
  test("invite link works once and creates the user with the invited role", async () => {
    const { url, expiresAt } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    expect(url).toMatch(/\/admin\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(71.9 * 3_600_000);
    const { userId } = await acceptInvite({ token: tokenOf(url), name: "New Person", password: NEW_PASSWORD });
    expect(await db.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ email: "new@example.test", role: "STAFF", name: "New Person" });
    expect((await signIn("new@example.test", NEW_PASSWORD)).status).toBe(200);
    await expect(acceptInvite({ token: tokenOf(url), name: "Again", password: NEW_PASSWORD })).rejects.toThrow("This link has already been used.");
  });

  test("expired invite is refused", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    await db.userToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(acceptInvite({ token: tokenOf(url), name: "N", password: NEW_PASSWORD })).rejects.toThrow("This link has expired.");
  });

  test("revoked invite is refused", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    await revokeInvite((await db.userToken.findFirstOrThrow()).id);
    await expect(acceptInvite({ token: tokenOf(url), name: "N", password: NEW_PASSWORD })).rejects.toThrow("This link was revoked.");
  });

  test("an unknown token is refused", async () => {
    await expect(acceptInvite({ token: "not-a-real-token", name: "N", password: NEW_PASSWORD })).rejects.toThrow("This link isn't valid.");
  });

  test("a new invite revokes the previous one for the same email", async () => {
    const first = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    await createInvite({ email: "new@example.test", role: "DEVELOPER", createdById: null });
    await expect(acceptInvite({ token: tokenOf(first.url), name: "N", password: NEW_PASSWORD })).rejects.toThrow("This link was revoked.");
  });

  test("invite for an existing account is refused", async () => {
    await createUser({ email: "staff@example.test" });
    await expect(createInvite({ email: "Staff@Example.test", role: "STAFF", createdById: null })).rejects.toThrow("An account with this email already exists.");
  });

  test("accepting is refused if an account was created for the email meanwhile", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    await createUser({ email: "new@example.test" });
    await expect(acceptInvite({ token: tokenOf(url), name: "N", password: NEW_PASSWORD })).rejects.toThrow("An account with this email already exists.");
  });

  test("email is normalised", async () => {
    await createInvite({ email: " New@Shop.TEST ", role: "STAFF", createdById: null });
    expect((await db.userToken.findFirstOrThrow()).email).toBe("new@shop.test");
  });

  test("an invalid email is refused", async () => {
    await expect(createInvite({ email: "not-an-email", role: "STAFF", createdById: null })).rejects.toThrow("Enter a valid email address.");
  });

  test("short passwords and empty names are refused", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    await expect(acceptInvite({ token: tokenOf(url), name: "N", password: "short" })).rejects.toThrow("Use at least 12 characters for the password.");
    await expect(acceptInvite({ token: tokenOf(url), name: "  ", password: NEW_PASSWORD })).rejects.toThrow("Enter your name.");
  });

  test("only the hash is stored", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    const row = await db.userToken.findFirstOrThrow();
    expect(JSON.stringify(row)).not.toContain(tokenOf(url));
  });

  test("peekToken shows who an open link is for, and nothing for a used one", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "OWNER", createdById: null });
    expect(await peekToken(tokenOf(url), "INVITE")).toEqual({ email: "new@example.test", role: "OWNER" });
    expect(await peekToken(tokenOf(url), "PASSWORD_RESET")).toBeNull();
    await acceptInvite({ token: tokenOf(url), name: "N", password: NEW_PASSWORD });
    expect(await peekToken(tokenOf(url), "INVITE")).toBeNull();
  });
});

describe("reset links", () => {
  test("reset link changes the password, ends sessions and keeps two-factor", async () => {
    const u = await createUser({ email: "owner@example.test", role: "OWNER" });
    await enableTwoFactor("owner@example.test");
    const { url, expiresAt } = await createResetLink({ userId: u.id, createdById: null });
    expect(url).toContain("/admin/reset/");
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(2 * 3_600_000);
    await consumeResetLink({ token: tokenOf(url), password: NEW_PASSWORD });
    expect(await db.session.count({ where: { userId: u.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).twoFactorEnabled).toBe(true);
    expect((await signIn("owner@example.test", NEW_PASSWORD)).json?.twoFactorRedirect).toBe(true);
    await expect(consumeResetLink({ token: tokenOf(url), password: NEW_PASSWORD })).rejects.toThrow("This link has already been used.");
  });

  test("an invite token can't be used as a reset link", async () => {
    const { url } = await createInvite({ email: "new@example.test", role: "STAFF", createdById: null });
    await expect(consumeResetLink({ token: tokenOf(url), password: NEW_PASSWORD })).rejects.toThrow("This link isn't valid.");
  });
});

describe("server commands", () => {
  test("create-owner prints an owner invite when no owner exists", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await createOwner(["--email", "boss@example.test"])).toBe(0);
    expect(log.mock.calls.flat().join(" ")).toMatch(/\/admin\/invite\//);
    expect(await db.userToken.findFirstOrThrow()).toMatchObject({ email: "boss@example.test", role: "OWNER", kind: "INVITE" });
    expect(await db.auditLog.count({ where: { action: "user.owner_bootstrap_invite", actorType: "SYSTEM" } })).toBe(1);
    log.mockRestore();
  });

  test("create-owner refuses when an active owner exists", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await createOwner(["--email", "boss@example.test"])).toBe(1);
    expect(err.mock.calls.flat().join(" ")).toContain("An active Owner already exists. Ask them to invite you.");
    expect(await db.userToken.count()).toBe(0);
    err.mockRestore();
  });

  test("reset-two-factor clears two-factor and sessions and writes an audit row", async () => {
    const u = await createUser({ email: "owner@example.test", role: "OWNER" });
    await enableTwoFactor("owner@example.test");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await resetTwoFactor(["--email", "Owner@example.test"])).toBe(0);
    expect(log.mock.calls.flat().join(" ")).toContain("Two-factor login cleared for owner@example.test. They must set it up again at next sign-in.");
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).twoFactorEnabled).toBe(false);
    expect(await db.twoFactor.count()).toBe(0);
    expect(await db.session.count()).toBe(0);
    expect(await db.auditLog.count({ where: { action: "user.two_factor_reset_cli", entityId: u.id } })).toBe(1);
    log.mockRestore();
  });

  test("reset-two-factor fails for an unknown email", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await resetTwoFactor(["--email", "nobody@example.test"])).toBe(1);
    err.mockRestore();
  });

  test("reset-password with no email lists the active admin accounts", async () => {
    await createUser({ email: "owner@example.test", role: "OWNER" });
    await createUser({ email: "gone@example.test", role: "STAFF", status: "DISABLED" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await resetPassword([])).toBe(0);
    const out = log.mock.calls.flat().join("\n");
    expect(out).toContain("owner@example.test (Owner)");
    expect(out).not.toContain("gone@example.test");
    expect(await db.userToken.count()).toBe(0);
    log.mockRestore();
  });

  test("reset-password prints a working reset link and writes an audit row", async () => {
    const u = await createUser({ email: "owner@example.test", role: "OWNER" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await resetPassword(["--email", "Owner@example.test"])).toBe(0);
    const url = log.mock.calls
      .flat()
      .join(" ")
      .match(/\S+\/admin\/reset\/\S+/)![0];
    expect(await db.auditLog.count({ where: { action: "user.reset_link_cli", actorType: "SYSTEM", entityId: u.id } })).toBe(1);
    await consumeResetLink({ token: tokenOf(url), password: NEW_PASSWORD });
    expect((await signIn("owner@example.test", NEW_PASSWORD)).status).toBe(200);
    log.mockRestore();
  });

  test("reset-password refuses an unknown or disabled account", async () => {
    await createUser({ email: "gone@example.test", role: "STAFF", status: "DISABLED" });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await resetPassword(["--email", "nobody@example.test"])).toBe(1);
    expect(await resetPassword(["--email", "gone@example.test"])).toBe(1);
    expect(await db.userToken.count()).toBe(0);
    err.mockRestore();
  });
});
