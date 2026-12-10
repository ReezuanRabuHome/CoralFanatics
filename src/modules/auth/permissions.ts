/**
 * Roles and permissions (Deliverable 6 §10). Pure: no database, no framework.
 * The server checks these on every admin page and action; hiding menu items is cosmetic only.
 */

export type Role = "DEVELOPER" | "OWNER" | "STAFF";

export type Permission =
  | "dashboard.view"
  | "dashboard.revenue"
  | "catalog.edit"
  | "catalog.publish"
  | "catalog.price"
  | "catalog.archive"
  | "inventory.adjust"
  | "livestock.status"
  | "livestock.undoSale"
  | "orders.view"
  | "orders.fulfil"
  | "orders.refund"
  | "orders.cancelPaid"
  | "customers.view"
  | "customers.viewFull"
  | "customers.export"
  | "customers.pdpa"
  | "reports.view"
  | "settings.manage"
  | "users.manage"
  | "audit.view"
  | "system.view"
  | "system.manage"
  | "members.manage"
  | "members.coverage"
  | "catalog.delete";

/**
 * The Staff cells §10 marks "configurable", stored in Setting['staffPermissions'], plus Manage members (memberships
 * design). A stored value without a key reads as that key's default.
 */
export type StaffToggles = { viewRevenue: boolean; publish: boolean; changePrices: boolean; manageMembers: boolean };

/** "✓ (configurable)" starts on; plain "configurable" starts off. Manage members starts on. */
export const DEFAULT_STAFF_TOGGLES: StaffToggles = { viewRevenue: false, publish: true, changePrices: false, manageMembers: true };

export type Subject = { id: string; role: Role; status: "ACTIVE" | "DISABLED"; grantedPermissions: string[] };

const BASE: Record<Role, readonly Permission[]> = {
  OWNER: [
    "dashboard.view",
    "dashboard.revenue",
    "catalog.edit",
    "catalog.publish",
    "catalog.price",
    "catalog.archive",
    "inventory.adjust",
    "livestock.status",
    "livestock.undoSale",
    "orders.view",
    "orders.fulfil",
    "orders.refund",
    "orders.cancelPaid",
    "customers.view",
    "customers.viewFull",
    "customers.export",
    "customers.pdpa",
    "reports.view",
    "settings.manage",
    "users.manage",
    "audit.view",
    "system.view",
    "members.manage",
    // Choosing what a membership covers: the Owner's only, never a switch or a grant.
    "members.coverage",
    // Deleting from the catalogue: the Owner's and the Developer's, never a Staff switch or a grant.
    "catalog.delete",
  ],
  // No financial actions (cancelling a paid order, refunds), no settings, no customer export or PDPA tools; users only when the Owner grants it.
  DEVELOPER: [
    "dashboard.view",
    "dashboard.revenue",
    "catalog.edit",
    "catalog.publish",
    "catalog.price",
    "catalog.archive",
    "inventory.adjust",
    "livestock.status",
    "orders.view",
    "orders.fulfil",
    "customers.view",
    "customers.viewFull",
    "reports.view",
    "audit.view",
    "system.view",
    "system.manage",
    "catalog.delete",
  ],
  STAFF: ["dashboard.view", "catalog.edit", "inventory.adjust", "livestock.status", "orders.view", "orders.fulfil", "customers.view"],
};

/** Permissions the Owner may grant to a Developer. */
const GRANTABLE: Partial<Record<Role, readonly Permission[]>> = { DEVELOPER: ["users.manage"] };

const STAFF_TOGGLE: Partial<Record<Permission, keyof StaffToggles>> = {
  "dashboard.revenue": "viewRevenue",
  "catalog.publish": "publish",
  "catalog.price": "changePrices",
  "members.manage": "manageMembers",
};

export function can(user: Subject, p: Permission, staff: StaffToggles = DEFAULT_STAFF_TOGGLES): boolean {
  if (user.status !== "ACTIVE") return false;
  if (BASE[user.role].includes(p)) return true;
  if (user.role === "STAFF" && STAFF_TOGGLE[p]) return staff[STAFF_TOGGLE[p]];
  return (GRANTABLE[user.role] ?? []).includes(p) && user.grantedPermissions.includes(p);
}

export type UserAction = "invite" | "changeRole" | "disable" | "enable" | "resetLink" | "clearTwoFactor" | "requireTwoFactor" | "revokeInvite";

const SELF_FORBIDDEN: readonly UserAction[] = ["changeRole", "disable", "clearTwoFactor"];
const PRIVILEGED: readonly Role[] = ["OWNER", "DEVELOPER"];

/**
 * Who may manage whom. Checked in order:
 * 1. the actor needs users.manage;
 * 2. nobody changes their own role, disables themselves or clears their own two-factor;
 * 3. Owner and Developer accounts (as target or as the new role) are managed by an Owner only;
 * 4. an Owner's two-factor login is only cleared on the server (npm run admin:reset-two-factor);
 * 5. demoting or disabling an Owner needs at least two active Owners.
 */
export function canManageUser(
  actor: Subject,
  action: UserAction,
  target: { id?: string; role: Role },
  ctx: { newRole?: Role; activeOwnerCount: number },
): { ok: true } | { ok: false; reason: string } {
  if (!can(actor, "users.manage")) return { ok: false, reason: "You don't have permission to manage users." };
  if (target.id === actor.id && SELF_FORBIDDEN.includes(action)) return { ok: false, reason: "You can't change your own role, status or two-factor login." };
  const touchesPrivileged = PRIVILEGED.includes(target.role) || (ctx.newRole !== undefined && PRIVILEGED.includes(ctx.newRole));
  if (touchesPrivileged && actor.role !== "OWNER") return { ok: false, reason: "Only an Owner can manage Owner or Developer accounts." };
  if (action === "clearTwoFactor" && target.role === "OWNER") return { ok: false, reason: "An Owner's two-factor login can only be reset on the server." };
  const removesOwner = target.role === "OWNER" && (action === "disable" || (action === "changeRole" && ctx.newRole !== "OWNER"));
  if (removesOwner && ctx.activeOwnerCount < 2) return { ok: false, reason: "There must always be at least one active Owner." };
  return { ok: true };
}
