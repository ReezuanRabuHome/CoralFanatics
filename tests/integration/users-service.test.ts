import { afterAll, beforeEach, describe, expect, test } from "vitest";
import type { Actor } from "@/modules/auth/session";
import { getActor } from "@/modules/auth/session";
import {
  changeRole,
  clearTwoFactor,
  generateResetLink,
  inviteUser,
  listUsers,
  revokeInvite,
  setTwoFactorRequired,
  setUsersGrant,
  setUserStatus,
} from "@/modules/users/service";
import { createUser, db, enableTwoFactor, headersFor, resetData, signIn } from "./helpers";
import { acceptInvite, consumeResetLink } from "@/modules/users/tokens";

type U = Awaited<ReturnType<typeof createUser>>;
const actorOf = (u: U, extra: Partial<Actor> = {}): Actor => ({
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

let owner: U, dev: U, staff: U;
beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  dev = await createUser({ email: "dev@example.test", role: "DEVELOPER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(() => db.$disconnect());

const audits = (action: string) => db.auditLog.findMany({ where: { action } });
const grantedDev = () => actorOf(dev, { grantedPermissions: ["users.manage"] });

describe("invites", () => {
  test("owner invites staff, which writes one audit row", async () => {
    const r = await inviteUser(actorOf(owner), { email: "new@example.test", role: "STAFF" });
    expect(r.ok && r.url).toMatch(/\/admin\/invite\//);
    const rows = await audits("user.invited");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: owner.id,
      actorType: "USER",
      entityId: "new@example.test",
      after: { email: "new@example.test", role: "STAFF" },
    });
  });

  test("staff cannot invite", async () => {
    expect(await inviteUser(actorOf(staff), { email: "new@example.test", role: "STAFF" })).toEqual({
      ok: false,
      error: "You don't have permission to manage users.",
    });
    expect(await db.userToken.count()).toBe(0);
  });

  test("a developer without the grant is refused; with it they can invite staff but not an owner", async () => {
    expect((await inviteUser(actorOf(dev), { email: "a@example.test", role: "STAFF" })).ok).toBe(false);
    expect((await inviteUser(grantedDev(), { email: "a@example.test", role: "STAFF" })).ok).toBe(true);
    expect((await inviteUser(grantedDev(), { email: "b@example.test", role: "OWNER" })).ok).toBe(false);
  });

  test("bad input is refused with a plain message", async () => {
    expect(await inviteUser(actorOf(owner), { email: "nope", role: "STAFF" })).toEqual({ ok: false, error: "Enter a valid email address." });
    expect((await inviteUser(actorOf(owner), { email: "a@example.test", role: "KING" })).ok).toBe(false);
  });

  test("revoking an invite is audited", async () => {
    await inviteUser(actorOf(owner), { email: "new@example.test", role: "STAFF" });
    const invite = await db.userToken.findFirstOrThrow();
    expect((await revokeInvite(actorOf(owner), { inviteId: invite.id })).ok).toBe(true);
    expect((await db.userToken.findFirstOrThrow()).revokedAt).not.toBeNull();
    expect(await audits("user.invite_revoked")).toHaveLength(1);
  });

  test("a granted developer cannot revoke an owner invite", async () => {
    await inviteUser(actorOf(owner), { email: "boss2@example.test", role: "OWNER" });
    const invite = await db.userToken.findFirstOrThrow();
    expect((await revokeInvite(grantedDev(), { inviteId: invite.id })).ok).toBe(false);
  });
});

describe("ownership rules", () => {
  test("a developer cannot demote, disable, reset or clear two-factor for the owner", async () => {
    const d = grantedDev();
    expect((await changeRole(d, { userId: owner.id, role: "STAFF" })).ok).toBe(false);
    expect((await setUserStatus(d, { userId: owner.id, status: "DISABLED" })).ok).toBe(false);
    expect((await generateResetLink(d, { userId: owner.id })).ok).toBe(false);
    expect((await clearTwoFactor(d, { userId: owner.id })).ok).toBe(false);
    expect(await db.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    expect(await db.userToken.count()).toBe(0);
  });

  test("the owner disables the developer, which ends the developer's sessions at once", async () => {
    const { cookie } = await signIn("dev@example.test");
    expect(await getActor(headersFor(cookie))).not.toBeNull();
    const r = await setUserStatus(actorOf(owner), { userId: dev.id, status: "DISABLED" });
    expect(r.ok).toBe(true);
    expect(await db.session.count({ where: { userId: dev.id } })).toBe(0);
    expect(await getActor(headersFor(cookie))).toBeNull();
    expect(await audits("user.disabled")).toHaveLength(1);
  });

  test("a disabled user can be enabled again", async () => {
    await setUserStatus(actorOf(owner), { userId: staff.id, status: "DISABLED" });
    expect((await setUserStatus(actorOf(owner), { userId: staff.id, status: "ACTIVE" })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: staff.id } })).status).toBe("ACTIVE");
    expect(await audits("user.enabled")).toHaveLength(1);
  });

  test("the last owner cannot be disabled or demoted", async () => {
    const second = await createUser({ email: "owner2@example.test", role: "OWNER", status: "DISABLED" });
    expect((await setUserStatus(actorOf(second, { status: "ACTIVE" }), { userId: owner.id, status: "DISABLED" })).ok).toBe(false);
  });

  test("with two owners, one can demote the other", async () => {
    const second = await createUser({ email: "owner2@example.test", role: "OWNER" });
    expect((await changeRole(actorOf(owner), { userId: second.id, role: "STAFF" })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: second.id } })).role).toBe("STAFF");
  });

  test("nobody can change their own role", async () => {
    expect(await changeRole(actorOf(owner), { userId: owner.id, role: "STAFF" })).toEqual({
      ok: false,
      error: "You can't change your own role, status or two-factor login.",
    });
  });

  test("a role change writes before and after, and clears developer grants", async () => {
    await db.user.update({ where: { id: dev.id }, data: { grantedPermissions: ["users.manage"] } });
    expect((await changeRole(actorOf(owner), { userId: dev.id, role: "STAFF" })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: dev.id } })).grantedPermissions).toEqual([]);
    const [row] = await audits("user.role_changed");
    expect(row).toMatchObject({ entityId: dev.id, before: { role: "DEVELOPER" }, after: { role: "STAFF" } });
  });

  test("an unknown user is refused", async () => {
    expect(await changeRole(actorOf(owner), { userId: "missing", role: "STAFF" })).toEqual({ ok: false, error: "That user no longer exists." });
  });
});

describe("two-factor and resets", () => {
  test("owner requires two-factor for staff", async () => {
    expect((await setTwoFactorRequired(actorOf(owner), { userId: staff.id, required: true })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: staff.id } })).twoFactorRequired).toBe(true);
    expect(await audits("user.two_factor_required_changed")).toHaveLength(1);
  });

  test("owner clears staff two-factor", async () => {
    await enableTwoFactor("staff@example.test");
    expect((await clearTwoFactor(actorOf(owner), { userId: staff.id })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: staff.id } })).twoFactorEnabled).toBe(false);
    expect(await db.twoFactor.count({ where: { userId: staff.id } })).toBe(0);
    expect(await db.session.count({ where: { userId: staff.id } })).toBe(0);
    expect(await audits("user.two_factor_cleared")).toHaveLength(1);
  });

  test("owner generates a reset link, which is audited without the link itself", async () => {
    const r = await generateResetLink(actorOf(owner), { userId: staff.id });
    expect(r.ok && r.url).toContain("/admin/reset/");
    const [row] = await audits("user.reset_link_created");
    expect(JSON.stringify(row)).not.toContain(r.ok ? r.url.split("/").pop()! : "x");
  });
});

describe("open links don't outlive a change of role or access", () => {
  const tokenOf = (url: string) => url.split("/").pop()!;

  test("a reset link made before the target was promoted to Owner no longer works", async () => {
    const r = await generateResetLink(grantedDev(), { userId: staff.id });
    if (!r.ok) throw new Error(r.error);
    expect((await changeRole(actorOf(owner), { userId: staff.id, role: "OWNER" })).ok).toBe(true);
    await expect(consumeResetLink({ token: tokenOf(r.url), password: "a-takeover-password-1" })).rejects.toThrow("This link was revoked.");
  });

  test("disabling a user revokes their open reset links", async () => {
    const r = await generateResetLink(actorOf(owner), { userId: staff.id });
    if (!r.ok) throw new Error(r.error);
    await setUserStatus(actorOf(owner), { userId: staff.id, status: "DISABLED" });
    await expect(consumeResetLink({ token: tokenOf(r.url), password: "a-takeover-password-1" })).rejects.toThrow("This link was revoked.");
  });

  test("removing a developer's grant revokes the links and invites they made", async () => {
    await db.user.update({ where: { id: dev.id }, data: { grantedPermissions: ["users.manage"] } });
    const reset = await generateResetLink(grantedDev(), { userId: staff.id });
    const invite = await inviteUser(grantedDev(), { email: "new@example.test", role: "STAFF" });
    if (!reset.ok || !invite.ok) throw new Error("setup failed");
    expect((await setUsersGrant(actorOf(owner), { userId: dev.id, granted: false })).ok).toBe(true);
    await expect(consumeResetLink({ token: tokenOf(reset.url), password: "a-takeover-password-1" })).rejects.toThrow("This link was revoked.");
    expect((await db.userToken.findFirstOrThrow({ where: { kind: "INVITE" } })).revokedAt).not.toBeNull();
  });

  test("demoting an owner revokes the invites they created", async () => {
    const second = await createUser({ email: "owner2@example.test", role: "OWNER" });
    expect((await inviteUser(actorOf(second), { email: "boss3@example.test", role: "OWNER" })).ok).toBe(true);
    expect((await changeRole(actorOf(owner), { userId: second.id, role: "STAFF" })).ok).toBe(true);
    expect((await db.userToken.findFirstOrThrow({ where: { email: "boss3@example.test" } })).revokedAt).not.toBeNull();
  });
});

/** The owner's decision (2 Dec): the shop has several Owner and several Staff accounts. */
describe("several Owners and several Staff", () => {
  const tokenOf = (url: string) => url.split("/").pop()!;
  const join = async (inviter: Actor, email: string, role: "OWNER" | "STAFF") => {
    const r = await inviteUser(inviter, { email, role });
    if (!r.ok) throw new Error(r.error);
    const { userId } = await acceptInvite({ token: tokenOf(r.url), name: email.split("@")[0]!, password: "a-long-enough-password-1" });
    return db.user.findUniqueOrThrow({ where: { id: userId } });
  };

  test("an Owner invites a second Owner and more Staff; both Owners manage everyone; the last Owner stays", async () => {
    const owner2 = await join(actorOf(owner), "owner2@example.test", "OWNER");
    const staff2 = await join(actorOf(owner), "staff2@example.test", "STAFF");
    const staff3 = await join(actorOf(owner2), "staff3@example.test", "STAFF");
    const owner3 = await join(actorOf(owner2), "owner3@example.test", "OWNER");
    expect(await db.user.count({ where: { role: "OWNER", status: "ACTIVE" } })).toBe(3);
    expect(await db.user.count({ where: { role: "STAFF", status: "ACTIVE" } })).toBe(3);

    const listed = await listUsers(actorOf(owner2));
    if (!listed.ok) throw new Error(listed.error);
    expect(
      listed.users
        .filter((u) => u.role === "OWNER")
        .map((u) => u.email)
        .sort(),
    ).toEqual(["owner2@example.test", "owner3@example.test", "owner@example.test"]);
    // Each Owner may act on every other account, the other Owners included.
    for (const u of listed.users.filter((u) => u.id !== owner2.id)) expect(u.allowed.disable).toBe(true);

    expect((await setUserStatus(actorOf(owner2), { userId: staff2.id, status: "DISABLED" })).ok).toBe(true);
    expect((await setUserStatus(actorOf(owner), { userId: staff3.id, status: "DISABLED" })).ok).toBe(true);
    expect((await changeRole(actorOf(owner3), { userId: owner2.id, role: "STAFF" })).ok).toBe(true);
    expect((await setUserStatus(actorOf(owner), { userId: owner3.id, status: "DISABLED" })).ok).toBe(true);
    // One active Owner left: nobody can remove them.
    expect(await changeRole(actorOf(owner3, { status: "ACTIVE" }), { userId: owner.id, role: "STAFF" })).toEqual({
      ok: false,
      error: "There must always be at least one active Owner.",
    });
  });
});

describe("developer grant", () => {
  test("only the owner can grant a developer user management", async () => {
    expect((await setUsersGrant(grantedDev(), { userId: dev.id, granted: true })).ok).toBe(false);
    expect((await setUsersGrant(actorOf(owner), { userId: staff.id, granted: true })).ok).toBe(false);
    expect((await setUsersGrant(actorOf(owner), { userId: dev.id, granted: true })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: dev.id } })).grantedPermissions).toEqual(["users.manage"]);
    expect((await setUsersGrant(actorOf(owner), { userId: dev.id, granted: false })).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: dev.id } })).grantedPermissions).toEqual([]);
    expect(await audits("user.grant_changed")).toHaveLength(2);
  });
});

describe("listing", () => {
  test("owner sees users, open invites and which actions are allowed per user", async () => {
    await inviteUser(actorOf(owner), { email: "new@example.test", role: "STAFF" });
    const r = await listUsers(actorOf(owner));
    if (!r.ok) throw new Error(r.error);
    expect(r.users.map((u) => u.email).sort()).toEqual(["dev@example.test", "owner@example.test", "staff@example.test"]);
    expect(r.invites.map((i) => i.email)).toEqual(["new@example.test"]);
    const self = r.users.find((u) => u.id === owner.id)!;
    expect(self.allowed.changeRole).toBe(false);
    expect(r.users.find((u) => u.id === dev.id)!.allowed.disable).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/password|secret|tokenHash/i);
  });

  test("a granted developer sees no controls on the owner row", async () => {
    const r = await listUsers(grantedDev());
    if (!r.ok) throw new Error(r.error);
    const row = r.users.find((u) => u.id === owner.id)!;
    expect(Object.values(row.allowed).some(Boolean)).toBe(false);
  });

  test("staff cannot list users", async () => {
    expect((await listUsers(actorOf(staff))).ok).toBe(false);
  });
});
