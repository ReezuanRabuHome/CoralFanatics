import { randomBytes } from "node:crypto";
import ExcelJS from "exceljs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import pkg from "../../package.json";
import type { Actor } from "@/modules/auth/session";
import { actorOf, call, createUser, db, enableTwoFactor, headersFor, resetData, signIn, totp, CHANGI_ROAD } from "./helpers";

// Pages check their own permission through requirePermission; here they are handed the actor under test.
const PAGE = vi.hoisted(() => ({ actor: null as unknown as Actor }));
vi.mock("@/modules/auth/session", async (real) => ({ ...(await real<object>()), requirePermission: async () => PAGE.actor }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Client controls on the pages (forms, table menus) use the router; there is none when rendering to a string here.
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }),
  usePathname: () => "/admin/settings",
  useSearchParams: () => new URLSearchParams(),
}));

// The HitPay settings the Payments section reports on. Values are random per run, so a match can't be a coincidence.
const HITPAY = vi.hoisted(() => ({ base: "https://api.hit-pay.com", key: undefined as string | undefined, salt: undefined as string | undefined }));
vi.mock("@/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/env")>();
  const over: Record<string, () => unknown> = { HITPAY_API_BASE: () => HITPAY.base, HITPAY_API_KEY: () => HITPAY.key, HITPAY_WEBHOOK_SALT: () => HITPAY.salt };
  const env = new Proxy(real.env, { get: (t, k) => (typeof k === "string" && over[k] ? over[k]() : t[k as keyof typeof t]) });
  return { ...real, env };
});

import { store } from "@/config/placeholders";
import { prisma } from "@/lib/db";
import { getStaffToggles, isActorAllowed } from "@/modules/auth/session";
import SettingsPage from "@/app/admin/(app)/settings/page";
import AuditPage from "@/app/admin/(app)/settings/audit/page";
import SystemPage from "@/app/admin/(app)/system/page";
import { GET as auditExportRoute } from "@/app/api/settings/audit/export/route";
import { changeCoralStatus, createCoral } from "@/modules/livestock/service";
import { AUDIT_PAGE_SIZE, exportAuditLog, listAuditLog } from "@/modules/settings/audit-log";
import { parseAuditQuery } from "@/modules/settings/audit-query";
import { notificationRecipients } from "@/modules/settings/notifications";
import { paymentsStatus, updateNotifications, updateStaffPermissions } from "@/modules/settings/service";
import { systemStatus } from "@/modules/system/service";
import { recordHeartbeat } from "@/modules/worker/heartbeat";

/**
 * Settings, the audit log and the System page (Phase 6 Task 5, spec Goal 8, Deliverable 6 §9).
 */

afterAll(async () => {
  await db.$disconnect();
});

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, dev: U;

beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  dev = await createUser({ email: "dev@example.test", role: "DEVELOPER", name: "Dee Dev" });
  HITPAY.base = "https://api.hit-pay.com";
  HITPAY.key = undefined;
  HITPAY.salt = undefined;
});

const html = async (page: () => Promise<unknown>, actor: Actor) => {
  PAGE.actor = actor;
  return renderToStaticMarkup((await page()) as React.ReactElement);
};

/** A published coral species, and one draft coral of it with a photo (ready to publish). */
async function coralFixture() {
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const draft = await db.specimen.create({ data: { code: "CF-SPS-0900", outletId: CHANGI_ROAD, productId: species.id, priceCents: 9_000, status: "DRAFT" } });
  await db.productImage.create({ data: { specimenId: draft.id, r2KeyBase: "uploads/draft", width: 800, height: 600, altText: "" } });
  return { species, draft };
}

describe("Staff permissions", () => {
  test("owner turns off staff publishing; staff then can't publish", async () => {
    const { species, draft } = await coralFixture();
    // Publishing is on for Staff by default (Deliverable 6 §10, "✓ (configurable)").
    const before = await html(SettingsPage, actorOf(owner));
    expect(before).toMatch(/<input[^>]*name="publish"[^>]*checked/);

    const r = await updateStaffPermissions(actorOf(owner), { viewRevenue: false, publish: false, changePrices: false });
    expect(r).toEqual({ ok: true, toggles: { viewRevenue: false, publish: false, changePrices: false, manageMembers: true } });
    const row = await db.auditLog.findFirstOrThrow({ where: { action: "settings.staff_permissions_changed" } });
    expect(row).toMatchObject({
      actorUserId: owner.id,
      entityType: "setting",
      entityId: "staffPermissions",
      before: { viewRevenue: false, publish: true, changePrices: false },
      after: { viewRevenue: false, publish: false, changePrices: false },
    });

    // On Staff's very next request: no publishing, by either route.
    expect(await createCoral(actorOf(staff), { speciesId: species.id, priceCents: 8_000, uploadIds: ["x"], publish: true })).toEqual({
      ok: false,
      error: "You don't have permission to publish.",
    });
    expect(await changeCoralStatus(actorOf(staff), { code: draft.code, action: "publish" })).toEqual({
      ok: false,
      error: "You don't have permission to do that.",
    });
    expect((await db.specimen.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
    // Saving a draft is still allowed; the Owner still publishes.
    expect((await createCoral(actorOf(staff), { speciesId: species.id, priceCents: 8_000, uploadIds: [], publish: false })).ok).toBe(true);
    expect(await html(SettingsPage, actorOf(owner))).not.toMatch(/<input[^>]*name="publish"[^>]*checked/);

    // Turned back on: Staff publish again, a never-published coral included ("Change prices" stays off; the owner's
    // decision, 2 Dec).
    expect((await updateStaffPermissions(actorOf(owner), { viewRevenue: false, publish: true, changePrices: false })).ok).toBe(true);
    expect(await changeCoralStatus(actorOf(staff), { code: draft.code, action: "publish" })).toEqual({ ok: true, status: "AVAILABLE" });
  });

  test("the Staff switches include Manage members", async () => {
    // On by default, and a stored value without the key (saved before memberships) reads as on.
    await db.setting.create({ data: { key: "staffPermissions", value: { viewRevenue: false, publish: true, changePrices: false } } });
    expect(await getStaffToggles()).toMatchObject({ manageMembers: true });
    expect(await isActorAllowed(actorOf(staff), "members.manage")).toBe(true);

    const off = { viewRevenue: false, publish: true, changePrices: false, manageMembers: false };
    expect(await updateStaffPermissions(actorOf(owner), off)).toEqual({ ok: true, toggles: off });
    expect((await db.setting.findUniqueOrThrow({ where: { key: "staffPermissions" } })).value).toEqual(off);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "settings.staff_permissions_changed" } })).toMatchObject({
      before: { viewRevenue: false, publish: true, changePrices: false, manageMembers: true },
      after: off,
    });
    expect(await isActorAllowed(actorOf(staff), "members.manage")).toBe(false);

    // A save without the switch (a form that doesn't show it) keeps its saved value.
    const r = await updateStaffPermissions(actorOf(owner), { viewRevenue: true, publish: true, changePrices: false });
    expect(r).toEqual({ ok: true, toggles: { viewRevenue: true, publish: true, changePrices: false, manageMembers: false } });
    expect((await updateStaffPermissions(actorOf(owner), { ...off, manageMembers: "yes" })).ok).toBe(false);
  });

  test("only the Owner changes Staff permissions; the input is checked", async () => {
    const turnOn = { viewRevenue: true, publish: true, changePrices: true };
    for (const who of [staff, dev])
      expect(await updateStaffPermissions(actorOf(who), turnOn), who.email).toEqual({ ok: false, error: "Only the Owner can change settings." });
    expect((await updateStaffPermissions(actorOf(owner), { publish: "yes" })).ok).toBe(false);
    expect(await db.setting.count({ where: { key: "staffPermissions" } })).toBe(0);
    // No change, no audit row.
    expect((await updateStaffPermissions(actorOf(owner), { viewRevenue: false, publish: true, changePrices: false })).ok).toBe(true);
    expect(await db.auditLog.count({ where: { action: "settings.staff_permissions_changed" } })).toBe(0);
  });
});

describe("Notifications", () => {
  test("recipients: 1 to 5 checked addresses, saved and audited; the shop email until then", async () => {
    expect(await notificationRecipients()).toEqual([store.email]);
    const r = await updateNotifications(actorOf(owner), { recipients: [" Shop.Owner@Example.com ", "second@example.com", "shop.owner@example.com"] });
    expect(r).toEqual({ ok: true, recipients: ["shop.owner@example.com", "second@example.com"] });
    expect(await notificationRecipients()).toEqual(["shop.owner@example.com", "second@example.com"]);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "settings.notifications_changed" } })).toMatchObject({
      actorUserId: owner.id,
      entityType: "setting",
      entityId: "notifications",
      before: { recipients: [] },
      after: { recipients: ["shop.owner@example.com", "second@example.com"] },
    });

    expect(await updateNotifications(actorOf(owner), { recipients: [] })).toEqual({ ok: false, error: "Add at least one address." });
    expect(await updateNotifications(actorOf(owner), { recipients: ["  "] })).toEqual({ ok: false, error: "Add at least one address." });
    const six = Array.from({ length: 6 }, (_, i) => `a${i}@example.com`);
    expect(await updateNotifications(actorOf(owner), { recipients: six })).toEqual({ ok: false, error: "Up to 5 addresses." });
    expect(await updateNotifications(actorOf(owner), { recipients: ["not-an-email"] })).toEqual({ ok: false, error: "“not-an-email” isn't an email address." });
    for (const who of [staff, dev])
      expect(await updateNotifications(actorOf(who), { recipients: ["x@example.com"] })).toEqual({ ok: false, error: "Only the Owner can change settings." });
    expect(await notificationRecipients()).toEqual(["shop.owner@example.com", "second@example.com"]);
  });
});

describe("first saves", () => {
  test("two first saves at once take turns: the second records the first's values as its before", async () => {
    const [a, b] = await Promise.all([
      updateNotifications(actorOf(owner), { recipients: ["a@shop.example"] }),
      updateNotifications(actorOf(owner), { recipients: ["b@shop.example"] }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    const rows = await db.auditLog.findMany({ where: { action: "settings.notifications_changed" }, orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(2);
    const befores = rows.map((r) => (r.before as { recipients: string[] }).recipients);
    expect(befores.filter((x) => x.length === 0)).toHaveLength(1); // only one save saw the empty setting
    expect(befores[1]).toEqual((rows[0]!.after as { recipients: string[] }).recipients);

    const [c, d] = await Promise.all([
      updateStaffPermissions(actorOf(owner), { viewRevenue: true, publish: true, changePrices: false }),
      updateStaffPermissions(actorOf(owner), { viewRevenue: false, publish: false, changePrices: false }),
    ]);
    expect(c.ok && d.ok).toBe(true);
    const staffRows = await db.auditLog.findMany({ where: { action: "settings.staff_permissions_changed" }, orderBy: { createdAt: "asc" } });
    expect(staffRows).toHaveLength(2);
    expect(staffRows[1]!.before).toEqual(staffRows[0]!.after);
  });
});

describe("Payments", () => {
  test("settings shows key status, never values", async () => {
    HITPAY.key = `hpk_${randomBytes(24).toString("hex")}`;
    HITPAY.salt = `salt_${randomBytes(24).toString("hex")}`;
    const signed = (data: { signatureValid: boolean } & Record<string, unknown>) =>
      db.paymentEvent.create({ data: { dedupeKey: randomBytes(8).toString("hex"), eventType: "completed", payload: {}, ...data } });
    await signed({
      signatureValid: true,
      receivedAt: new Date("2026-11-30T02:00:00Z"),
      processedAt: new Date("2026-11-30T02:00:01Z"),
      note: "paid",
      attempts: 1,
    });
    await signed({
      signatureValid: true,
      receivedAt: new Date("2026-12-01T01:15:00Z"),
      processedAt: new Date("2026-12-01T01:15:01Z"),
      note: "already paid",
      attempts: 1,
    });
    await signed({
      signatureValid: false,
      receivedAt: new Date("2026-11-29T09:00:00Z"),
      processedAt: new Date("2026-11-29T09:00:00Z"),
      note: "Signature didn't match; ignored",
    });

    const s = await paymentsStatus(actorOf(owner));
    expect(s).toEqual({
      ok: true,
      mode: "Live",
      host: "api.hit-pay.com",
      keySet: true,
      saltSet: true,
      lastWebhook: { at: new Date("2026-12-01T01:15:00Z"), status: "Processed: already paid" },
      lastInvalid: { at: new Date("2026-11-29T09:00:00Z") },
    });
    // Nothing of either secret in what the service returns or the page sends.
    const page = await html(SettingsPage, actorOf(owner));
    for (const secret of [HITPAY.key, HITPAY.salt]) {
      for (let i = 0; i + 6 <= secret.length; i++) {
        const part = secret.slice(i, i + 6);
        expect(JSON.stringify(s).includes(part), `service holds "${part}"`).toBe(false);
        expect(page.includes(part), `page holds "${part}"`).toBe(false);
      }
    }
    expect(page.match(/Set ✓/g)).toHaveLength(2);
    expect(page).toContain("Live");
    expect(page).toContain("Processed: already paid");
    // The read-only store facts, from placeholders, each marked "to be confirmed".
    expect(page).toContain("Store details");
    expect(page).toMatch(/to be confirmed/i);
    expect(page).toContain('href="/admin/settings/audit"');
    expect(page).not.toContain("data-prototype-screen");

    // The sandbox, with neither secret set and no webhook yet.
    HITPAY.base = "https://api.sandbox.hit-pay.com";
    HITPAY.key = undefined;
    HITPAY.salt = undefined;
    await db.paymentEvent.deleteMany();
    expect(await paymentsStatus(actorOf(owner))).toEqual({
      ok: true,
      mode: "Sandbox",
      host: "api.sandbox.hit-pay.com",
      keySet: false,
      saltSet: false,
      lastWebhook: null,
      lastInvalid: null,
    });
    const empty = await html(SettingsPage, actorOf(owner));
    expect(empty.match(/Not set/g)).toHaveLength(2);
    expect(empty).toContain("Sandbox");
    expect(empty).toContain("None received yet");

    expect(await paymentsStatus(actorOf(dev))).toEqual({ ok: false, error: "Only the Owner can change settings." });
  });
});

describe("Audit log", () => {
  test("audit log filters and export", async () => {
    const row = (data: {
      action: string;
      entityType: string;
      entityId: string;
      createdAt: string;
      actorUserId?: string;
      actorType?: "USER" | "SYSTEM" | "WEBHOOK";
      after?: object;
      before?: object;
    }) => db.auditLog.create({ data: { actorType: data.actorUserId ? "USER" : "SYSTEM", ...data, createdAt: new Date(data.createdAt) } });
    await row({
      action: "order.cancelled",
      entityType: "order",
      entityId: "ord_1",
      actorUserId: owner.id,
      createdAt: "2026-11-30T15:59:00Z",
      before: { status: "CONFIRMED" },
      after: { status: "CANCELLED" },
    }); // 23:59 on 30 Nov in Singapore
    await row({ action: "coral.published", entityType: "coral", entityId: "CF-SPS-0001", actorUserId: staff.id, createdAt: "2026-11-30T16:30:00Z" }); // 00:30 on 1 Dec
    await row({ action: "coral.published", entityType: "coral", entityId: "CF-SPS-0002", actorUserId: staff.id, createdAt: "2026-12-01T02:00:00Z" });
    await row({ action: "order.expired", entityType: "order", entityId: "ord_2", createdAt: "2026-12-01T03:00:00Z" });
    await row({
      action: "order.paid",
      entityType: "order",
      entityId: "ord_3",
      actorType: "WEBHOOK",
      createdAt: "2026-12-01T04:00:00Z",
      after: { note: '<script>alert("x")</script>' },
    });

    const list = async (sp: Record<string, string>, who = owner) => {
      const r = await listAuditLog(actorOf(who), parseAuditQuery(sp));
      if (!r.ok) throw new Error(r.error);
      return r;
    };
    // Newest first by default, everyone's rows, with who did it in words.
    const all = await list({});
    expect(all.total).toBe(5);
    expect(all.rows.map((r) => [r.action, r.actorLabel])).toEqual([
      ["order.paid", "HitPay webhook"],
      ["order.expired", "System"],
      ["coral.published", "Sam Staff (Staff)"],
      ["coral.published", "Sam Staff (Staff)"],
      ["order.cancelled", "Olive Owner (Owner)"],
    ]);
    expect(all.facets.actions).toEqual(["coral.published", "order.cancelled", "order.expired", "order.paid"]);
    expect(all.facets.entities).toEqual(["coral", "order"]);
    expect(all.facets.actors.map((a) => a.label)).toEqual(["Olive Owner (Owner)", "Sam Staff (Staff)", "System", "HitPay webhook"]);
    // Filters: actor, action, entity, Singapore days, the entity id, and sorting.
    expect((await list({ actor: staff.id })).rows.map((r) => r.entityId)).toEqual(["CF-SPS-0002", "CF-SPS-0001"]);
    expect((await list({ actor: "SYSTEM,WEBHOOK" })).rows.map((r) => r.action)).toEqual(["order.paid", "order.expired"]);
    expect((await list({ action: "order.cancelled,order.paid" })).total).toBe(2);
    expect((await list({ entity: "coral" })).total).toBe(2);
    expect((await list({ at: "2026-12-01~2026-12-01" })).rows.map((r) => r.entityId)).toEqual(["ord_3", "ord_2", "CF-SPS-0002", "CF-SPS-0001"]);
    expect((await list({ at: "~2026-11-30" })).rows.map((r) => r.entityId)).toEqual(["ord_1"]);
    expect((await list({ q: "sps-0001" })).rows.map((r) => r.entityId)).toEqual(["CF-SPS-0001"]);
    expect((await list({ sort: "at", dir: "asc" })).rows[0]!.entityId).toBe("ord_1");
    expect((await list({ sort: "action", dir: "asc" })).rows.map((r) => r.action)).toEqual([
      "coral.published",
      "coral.published",
      "order.cancelled",
      "order.expired",
      "order.paid",
    ]);
    // The Who filter keeps real user ids: as the database made them (cuid2, read back from the User table), and in the
    // shape Better Auth's own id generator uses (32 letters and digits, both cases).
    const realIds = (await db.user.findMany({ select: { id: true } })).map((u) => u.id);
    expect(realIds.length).toBe(3);
    for (const id of realIds) expect(parseAuditQuery({ actor: id }).actor, id).toEqual([id]);
    const betterAuthStyle = "Xk3Pq9ZaB7cD2eF4gH6jK8mN1pQ5rS0t";
    expect(parseAuditQuery({ actor: `${staff.id},${betterAuthStyle},SYSTEM` }).actor).toEqual([staff.id, betterAuthStyle, "SYSTEM"]);
    // Junk in the address is dropped, not passed on.
    expect(parseAuditQuery({ actor: "'; DROP TABLE", action: "<b>", entity: "a b", sort: "nope" })).toEqual({});
    expect(AUDIT_PAGE_SIZE).toBe(200);

    // Owner and Developer; never Staff.
    expect((await list({}, dev)).total).toBe(5);
    expect(await listAuditLog(actorOf(staff), {})).toEqual({ ok: false, error: "Only the Owner and the Developer can see the audit log." });

    // The page shows before and after as escaped text, never as HTML.
    const page = await html(() => AuditPage({ searchParams: Promise.resolve({}) }), actorOf(owner));
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("CF-SPS-0001");

    // Export: the same rows as the filtered list, in its order, and an audit row of its own.
    const query = parseAuditQuery({ entity: "coral,order", sort: "at", dir: "asc" });
    const listed = await listAuditLog(actorOf(owner), query);
    // One query for the rows: no count and no facet queries.
    const count = vi.spyOn(prisma.auditLog, "count");
    const groupBy = vi.spyOn(prisma.auditLog, "groupBy");
    const findMany = vi.spyOn(prisma.auditLog, "findMany");
    const exported = await exportAuditLog(actorOf(owner), query, { now: new Date("2026-12-01T05:00:00Z") });
    expect([count.mock.calls.length, groupBy.mock.calls.length, findMany.mock.calls.length]).toEqual([0, 0, 1]);
    vi.restoreAllMocks();
    if (!exported.ok || !listed.ok) throw new Error("export failed");
    expect(exported.filename).toBe("coral-fanatics-audit-log-2026-12-01.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exported.file as unknown as ArrayBuffer);
    const sheet = wb.getWorksheet("Audit log")!;
    const header = (sheet.getRow(1).values as unknown[]).slice(1);
    expect(header).toEqual(["When", "Who", "Action", "Entity", "Entity id", "Before", "After", "IP address"]);
    const ids: unknown[] = [];
    sheet.eachRow((r, i) => i > 1 && ids.push(r.getCell(5).value));
    expect(ids).toEqual(listed.rows.map((r) => r.entityId));
    expect(sheet.getRow(6).getCell(7).value).toBe('{"note":"<script>alert(\\"x\\")</script>"}');
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "audit.exported" } })).toMatchObject({
      actorUserId: owner.id,
      entityType: "audit",
      entityId: "export",
      after: { filters: ["entity"], sort: { key: "at", dir: "asc" }, rows: 5 },
    });
    expect(await exportAuditLog(actorOf(owner), {}, { limit: 3 })).toEqual({
      ok: false,
      error: "This export would hold more than 3 audit rows. Narrow the filters (a date range, say) and try again.",
    });
    expect((await exportAuditLog(actorOf(staff), {})).ok).toBe(false);

    // The route: signed out and Staff get a 404; the Owner (with two-factor) gets the file.
    const get = (headers: Headers) => auditExportRoute(new Request("http://localhost:3000/api/settings/audit/export?entity=coral", { headers }));
    expect((await get(new Headers())).status).toBe(404);
    expect((await get(headersFor((await signIn("staff@example.test")).cookie))).status).toBe(404);
    const secret = await enableTwoFactor("owner@example.test");
    const first = await signIn("owner@example.test");
    const done = await call("/two-factor/verify-totp", { body: { code: totp(secret) }, cookie: first.cookie });
    const res = await get(headersFor(done.cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("System", () => {
  test("system page counts unprocessed payment events", async () => {
    const NOW = new Date("2026-12-01T05:00:00Z");
    const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
    const customer = await db.customer.create({ data: { email: "ana.lim@example.com", name: "Ana Lim" } });
    const order = await db.order.create({
      data: {
        number: "CF-10077",
        customerId: customer.id,
        contactEmail: customer.email,
        contactName: customer.name,
        fulfilmentMethod: "COLLECTION",
        subtotalCents: 1,
        totalCents: 1,
      },
    });
    const payment = await db.payment.create({ data: { orderId: order.id, providerPaymentRequestId: "pr-77", amountCents: 1 } });
    let k = 0;
    const event = (data: object) =>
      db.paymentEvent.create({ data: { dedupeKey: `k${(k += 1)}`, eventType: "completed", payload: {}, signatureValid: true, ...data } });
    // Unprocessed after tries: one linked to its order, one known only by the reference in its body.
    await event({ paymentId: payment.id, attempts: 2, receivedAt: hoursAgo(1), processingError: "Error" });
    await event({ attempts: 1, receivedAt: hoursAgo(3), payload: { reference_number: "CF-10078" } });
    // Not counted: processed, and just arrived (no try yet).
    await event({ attempts: 1, processedAt: hoursAgo(5), receivedAt: hoursAgo(5) });
    await event({ attempts: 0, receivedAt: NOW });
    // Bad signatures: 2 in the last day, 3 in the last 7 days, one older.
    for (const h of [2, 20, 24 * 3, 24 * 10]) await event({ signatureValid: false, processedAt: hoursAgo(h), receivedAt: hoursAgo(h) });
    // The outbox: two pending (the oldest 45 minutes old), one failed this week, one failed long ago, one sent.
    const mail = (data: object) => db.emailOutbox.create({ data: { to: "x@example.com", template: "order-new-owner", payload: {}, ...data } });
    await mail({ status: "PENDING", createdAt: new Date(NOW.getTime() - 45 * 60_000) });
    await mail({ status: "PENDING", createdAt: new Date(NOW.getTime() - 60_000) });
    await mail({ status: "FAILED", createdAt: hoursAgo(30) });
    await mail({ status: "FAILED", createdAt: hoursAgo(24 * 9) });
    await mail({ status: "SENT", createdAt: hoursAgo(1) });

    const r = await systemStatus(actorOf(dev), NOW);
    if (!r.ok) throw new Error(r.error);
    expect(r.version).toBe(pkg.version);
    expect(r.database.ok).toBe(true);
    expect(r.database.ms).toBeGreaterThanOrEqual(0);
    expect(r.outbox).toEqual({ pending: 2, oldestPendingAt: new Date(NOW.getTime() - 45 * 60_000), failed7d: 1 });
    expect(r.worker).toEqual({
      last: null,
      state: "unknown",
      warning: "The worker hasn't recorded a run yet: holds won't expire and emails won't send.",
    });
    expect(r.unprocessed!.count).toBe(2);
    expect(r.unprocessed!.events.map((e) => [e.orderNumber, e.attempts])).toEqual([
      ["CF-10077", 2],
      ["CF-10078", 1],
    ]);
    expect(r.invalidSignatures).toEqual({ day: 2, week: 3 });

    expect((await systemStatus(actorOf(owner), NOW)).ok).toBe(true);
    expect(await systemStatus(actorOf(staff), NOW)).toEqual({ ok: false, error: "Only the Owner and the Developer can see the System page." });

    const page = await html(SystemPage, actorOf(dev));
    expect(page).toContain(pkg.version);
    expect(page).toContain("CF-10077");
    expect(page).toContain("The worker hasn&#x27;t recorded a run yet: holds won&#x27;t expire and emails won&#x27;t send.");
    expect(page).toContain("Phase 7");
    expect(page).not.toContain("data-prototype-screen");
  });

  test("the worker's heartbeat: its last run while on time, a plain warning once it is over 5 minutes old", async () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    await recordHeartbeat({ at: minutesAgo(2), ok: true, released: 1, sent: 2, failedSteps: [] }, db);
    const r = await systemStatus(actorOf(owner));
    if (!r.ok) throw new Error(r.error);
    expect(r.worker).toMatchObject({ state: "ok", warning: null, last: { ok: true, released: 1, sent: 2 } });
    let page = await html(SystemPage, actorOf(owner));
    expect(page).toContain('data-worker-state="ok"');
    expect(page).toContain("Last run: 2 minutes ago");
    expect(page).not.toContain("hasn&#x27;t run");

    // A run with a failed step still counts as a run, and says which step.
    await recordHeartbeat({ at: minutesAgo(1), ok: false, released: 0, sent: 0, failedSteps: ["emails"] }, db);
    page = await html(SystemPage, actorOf(owner));
    expect(page).toContain("A step failed in that run (emails)");

    await recordHeartbeat({ at: minutesAgo(12), ok: true, released: 0, sent: 0, failedSteps: [] }, db);
    expect((await systemStatus(actorOf(dev))) as unknown).toMatchObject({ ok: true, worker: { state: "late" } });
    page = await html(SystemPage, actorOf(dev));
    expect(page).toContain('data-worker-state="late"');
    expect(page).toContain("The worker hasn&#x27;t run for 12 minutes: holds won&#x27;t expire and emails won&#x27;t send.");
    expect(page).toContain("Last run: 12 minutes ago");
  });
});
