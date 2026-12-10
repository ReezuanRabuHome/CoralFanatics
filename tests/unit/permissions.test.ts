import { describe, expect, test } from "vitest";
import { can, canManageUser, DEFAULT_STAFF_TOGGLES, type Permission, type Role, type Subject } from "@/modules/auth/permissions";

const user = (role: Role, extra: Partial<Subject> = {}): Subject => ({
  id: `${role.toLowerCase()}-1`,
  role,
  status: "ACTIVE",
  grantedPermissions: [],
  ...extra,
});

// Deliverable 6 §10, with the default Staff toggles (revenue off, publish on, prices off, manage members on).
//                                     DEV    OWNER  STAFF
const expected: Record<Permission, [boolean, boolean, boolean]> = {
  "dashboard.view": [true, true, true],
  "dashboard.revenue": [true, true, false],
  "catalog.edit": [true, true, true],
  "catalog.publish": [true, true, true],
  "catalog.price": [true, true, false],
  "catalog.archive": [true, true, false],
  "inventory.adjust": [true, true, true],
  "livestock.status": [true, true, true],
  "livestock.undoSale": [false, true, false],
  "orders.view": [true, true, true],
  "orders.fulfil": [true, true, true],
  "orders.refund": [false, true, false],
  "orders.cancelPaid": [false, true, false],
  "customers.view": [true, true, true],
  "customers.viewFull": [true, true, false],
  "customers.export": [false, true, false],
  "customers.pdpa": [false, true, false],
  "reports.view": [true, true, false],
  "settings.manage": [false, true, false],
  "users.manage": [false, true, false],
  "audit.view": [true, true, false],
  "system.view": [true, true, false],
  "system.manage": [true, false, false],
  "members.manage": [false, true, true],
  "members.coverage": [false, true, false],
  "catalog.delete": [true, true, false],
};

describe("permission matrix", () => {
  const roles: Role[] = ["DEVELOPER", "OWNER", "STAFF"];
  for (const [permission, row] of Object.entries(expected) as [Permission, [boolean, boolean, boolean]][]) {
    roles.forEach((role, i) => {
      test(`${role} ${row[i] ? "can" : "cannot"} ${permission}`, () => {
        expect(can(user(role), permission, DEFAULT_STAFF_TOGGLES)).toBe(row[i]);
      });
    });
  }

  test("default staff toggles are revenue off, publish on, prices off, manage members on", () => {
    expect(DEFAULT_STAFF_TOGGLES).toEqual({ viewRevenue: false, publish: true, changePrices: false, manageMembers: true });
  });

  test("toggles flip the configurable staff cells", () => {
    const staff = user("STAFF");
    const all = { viewRevenue: true, publish: false, changePrices: true, manageMembers: true };
    expect(can(staff, "dashboard.revenue", all)).toBe(true);
    expect(can(staff, "catalog.publish", all)).toBe(false);
    expect(can(staff, "catalog.price", all)).toBe(true);
  });

  test("toggles never affect owner or developer", () => {
    const none = { viewRevenue: false, publish: false, changePrices: false, manageMembers: false };
    expect(can(user("OWNER"), "catalog.publish", none)).toBe(true);
    expect(can(user("DEVELOPER"), "dashboard.revenue", none)).toBe(true);
  });

  test("members.manage: Owner yes, Developer no, Staff by the manageMembers switch (on by default)", () => {
    const on = { ...DEFAULT_STAFF_TOGGLES, manageMembers: true };
    const off = { ...DEFAULT_STAFF_TOGGLES, manageMembers: false };
    expect(can(user("OWNER"), "members.manage", off)).toBe(true);
    expect(can(user("DEVELOPER"), "members.manage", on)).toBe(false);
    expect(can(user("STAFF"), "members.manage")).toBe(true);
    expect(can(user("STAFF"), "members.manage", on)).toBe(true);
    expect(can(user("STAFF"), "members.manage", off)).toBe(false);
    expect(can(user("DEVELOPER", { grantedPermissions: ["members.manage"] }), "members.manage")).toBe(false);
  });

  test("members.coverage: Owner only, whatever the switches", () => {
    const allOn = { viewRevenue: true, publish: true, changePrices: true, manageMembers: true };
    expect(can(user("OWNER"), "members.coverage", { ...allOn, manageMembers: false })).toBe(true);
    expect(can(user("STAFF"), "members.coverage", allOn)).toBe(false);
    expect(can(user("DEVELOPER"), "members.coverage", allOn)).toBe(false);
    expect(can(user("STAFF", { grantedPermissions: ["members.coverage"] }), "members.coverage", allOn)).toBe(false);
  });

  test("catalog.delete is never a Staff switch or a grant", () => {
    expect(can(user("STAFF"), "catalog.delete", { viewRevenue: true, publish: true, changePrices: true, manageMembers: true })).toBe(false);
    expect(can(user("STAFF", { grantedPermissions: ["catalog.delete"] }), "catalog.delete")).toBe(false);
    expect(can(user("DEVELOPER", { grantedPermissions: ["catalog.delete"] }), "catalog.delete")).toBe(true);
    expect(can(user("DEVELOPER", { status: "DISABLED" }), "catalog.delete")).toBe(false);
  });

  test("a disabled owner has no permissions", () => {
    const disabled = user("OWNER", { status: "DISABLED" });
    expect((Object.keys(expected) as Permission[]).some((p) => can(disabled, p))).toBe(false);
  });

  test("a developer manages users only when granted", () => {
    expect(can(user("DEVELOPER"), "users.manage")).toBe(false);
    expect(can(user("DEVELOPER", { grantedPermissions: ["users.manage"] }), "users.manage")).toBe(true);
  });

  test("no one can be granted the Owner's money and PDPA actions", () => {
    for (const role of ["DEVELOPER", "STAFF"] as const)
      for (const p of ["orders.cancelPaid", "orders.refund", "customers.pdpa"] as const)
        expect(can(user(role, { grantedPermissions: [p] }), p), `${role} ${p}`).toBe(false);
  });

  test("staff cannot be granted user management", () => {
    expect(can(user("STAFF", { grantedPermissions: ["users.manage"] }), "users.manage")).toBe(false);
  });
});

describe("canManageUser", () => {
  const owner = user("OWNER");
  const dev = user("DEVELOPER");
  const grantedDev = user("DEVELOPER", { grantedPermissions: ["users.manage"] });
  const staff = user("STAFF");
  const ctx = { activeOwnerCount: 1 };

  test("owner can invite any role", () => {
    for (const role of ["OWNER", "DEVELOPER", "STAFF"] as Role[]) expect(canManageUser(owner, "invite", { role }, ctx).ok).toBe(true);
  });

  test("a developer with the grant can invite staff", () => {
    expect(canManageUser(grantedDev, "invite", { role: "STAFF" }, ctx).ok).toBe(true);
  });

  test("a developer with the grant cannot invite a developer or an owner", () => {
    const r = canManageUser(grantedDev, "invite", { role: "OWNER" }, ctx);
    expect(r).toEqual({ ok: false, reason: "Only an Owner can manage Owner or Developer accounts." });
    expect(canManageUser(grantedDev, "invite", { role: "DEVELOPER" }, ctx).ok).toBe(false);
  });

  test("a developer with the grant cannot promote staff to owner", () => {
    expect(canManageUser(grantedDev, "changeRole", { id: "s1", role: "STAFF" }, { ...ctx, newRole: "OWNER" }).ok).toBe(false);
  });

  test("a developer without the grant cannot manage anyone", () => {
    expect(canManageUser(dev, "invite", { role: "STAFF" }, ctx).ok).toBe(false);
  });

  test("a developer cannot demote, disable, reset or clear two-factor for the owner", () => {
    const target = { id: owner.id, role: "OWNER" as Role };
    for (const action of ["changeRole", "disable", "resetLink", "clearTwoFactor", "requireTwoFactor"] as const) {
      expect(canManageUser(grantedDev, action, target, { activeOwnerCount: 2, newRole: "STAFF" }).ok).toBe(false);
    }
  });

  test("the owner can disable the developer", () => {
    expect(canManageUser(owner, "disable", { id: dev.id, role: "DEVELOPER" }, ctx).ok).toBe(true);
  });

  test("the last owner cannot be disabled or demoted", () => {
    const other = { id: "owner-2", role: "OWNER" as Role };
    expect(canManageUser(owner, "disable", other, { activeOwnerCount: 1 })).toEqual({ ok: false, reason: "There must always be at least one active Owner." });
    expect(canManageUser(owner, "changeRole", other, { activeOwnerCount: 1, newRole: "STAFF" }).ok).toBe(false);
  });

  test("with two owners, one can demote or disable the other", () => {
    const other = { id: "owner-2", role: "OWNER" as Role };
    expect(canManageUser(owner, "disable", other, { activeOwnerCount: 2 }).ok).toBe(true);
    expect(canManageUser(owner, "changeRole", other, { activeOwnerCount: 2, newRole: "STAFF" }).ok).toBe(true);
  });

  test("nobody can change their own role, disable themselves or clear their own two-factor", () => {
    const self = { id: owner.id, role: "OWNER" as Role };
    for (const action of ["changeRole", "disable", "clearTwoFactor"] as const) {
      expect(canManageUser(owner, action, self, { activeOwnerCount: 3, newRole: "STAFF" }).ok).toBe(false);
    }
  });

  test("nobody clears an Owner's two-factor from the admin, not even another Owner", () => {
    expect(canManageUser(owner, "clearTwoFactor", { id: "owner-2", role: "OWNER" }, { activeOwnerCount: 2 })).toEqual({
      ok: false,
      reason: "An Owner's two-factor login can only be reset on the server.",
    });
  });

  test("the owner can clear two-factor for staff and the developer", () => {
    expect(canManageUser(owner, "clearTwoFactor", { id: "s1", role: "STAFF" }, ctx).ok).toBe(true);
    expect(canManageUser(owner, "clearTwoFactor", { id: dev.id, role: "DEVELOPER" }, ctx).ok).toBe(true);
  });

  test("staff cannot manage anyone", () => {
    expect(canManageUser(staff, "invite", { role: "STAFF" }, ctx)).toEqual({ ok: false, reason: "You don't have permission to manage users." });
  });

  test("a disabled owner cannot manage anyone", () => {
    expect(canManageUser(user("OWNER", { status: "DISABLED" }), "invite", { role: "STAFF" }, ctx).ok).toBe(false);
  });
});
