import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Actor } from "@/modules/auth/session";
import { actorOf, CHANGI_ROAD, createUser, db, resetData, YISHUN } from "./helpers";

const PAGE = vi.hoisted(() => ({ actor: null as unknown as Actor }));
vi.mock("@/modules/auth/session", async (real) => ({ ...(await real<object>()), requirePermission: async () => PAGE.actor }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }),
  usePathname: () => "/admin/settings/outlets",
  useSearchParams: () => new URLSearchParams(),
}));

import OutletsPage from "@/app/admin/(app)/settings/outlets/page";
import { storeAddress, storeHoursLines } from "@/lib/stores";
import { activeOutlets, allOutlets } from "@/modules/outlets/read";
import { closeOutlet, createOutlet, holdingsMessage, reopenOutlet, updateOutlet } from "@/modules/outlets/service";

/** Settings → Outlets (outlets design, decision 1): the Owner's outlets, audited, closed only when empty. */

afterAll(async () => {
  await db.$disconnect();
});

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, dev: U;
beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
  dev = await createUser({ email: "dev@example.test", role: "DEVELOPER" });
});

const hours = (days: string[], opens = "10:00", closes = "18:00") => Object.fromEntries(days.map((d) => [d, { opens, closes }]));
const TAMPINES = {
  name: "Tampines Hub",
  shortName: "Tampines",
  addressLines: "1 Tampines Walk\n#02-10",
  postalCode: "528523",
  hours: hours(["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]),
};

describe("the founding outlets", () => {
  test("the migration creates Changi Road (Hexacube) and Yishun from the confirmed facts", async () => {
    const outlets = await allOutlets();
    expect(outlets.map((o) => [o.id, o.slug, o.shortName, o.active])).toEqual([
      [CHANGI_ROAD, "changi-road", "Changi Road", true],
      [YISHUN, "yishun", "Yishun", true],
    ]);
    const [changi, yishun] = outlets;
    expect(storeAddress(changi!)).toBe("160 Changi Road, #B1-04 Hexacube, Singapore 419728");
    expect(storeHoursLines(changi!)).toEqual(["Monday to Sunday, 12pm to 8pm"]);
    expect(storeAddress(yishun!)).toBe("236 Yishun Ring Road, Singapore 760236");
    expect(storeHoursLines(yishun!)).toEqual(["Monday to Saturday, 12pm to 7pm", "Closed on Sunday"]);
  });
});

describe("managing outlets", () => {
  test("the Owner adds an outlet: audited, after the others, and shoppers see it", async () => {
    const r = await createOutlet(actorOf(owner), TAMPINES);
    expect(r.ok).toBe(true);
    const id = (r as { id: string }).id;
    const row = await db.outlet.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ name: "Tampines Hub", shortName: "Tampines", slug: "tampines", addressLines: ["1 Tampines Walk", "#02-10"], sortOrder: 2 });
    expect(storeHoursLines((await allOutlets()).find((o) => o.id === id)!)).toEqual(["Tuesday to Saturday, 10am to 6pm", "Closed on Monday and Sunday"]);
    expect((await activeOutlets()).map((o) => o.shortName)).toEqual(["Changi Road", "Yishun", "Tampines"]);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "outlet.created", entityId: id } });
    expect(log).toMatchObject({ actorUserId: owner.id, entityType: "outlet" });
    expect(log.after).toMatchObject({ name: "Tampines Hub", postalCode: "528523" });
  });

  test("Staff and Developers can't change outlets (settings.manage), and nothing is written", async () => {
    for (const u of [staff, dev]) {
      expect(await createOutlet(actorOf(u), TAMPINES)).toEqual({ ok: false, error: "Only the Owner can change outlets." });
      expect(await closeOutlet(actorOf(u), { id: YISHUN })).toEqual({ ok: false, error: "Only the Owner can change outlets." });
      expect(await updateOutlet(actorOf(u), { id: YISHUN, ...TAMPINES })).toMatchObject({ ok: false });
    }
    expect(await db.outlet.count()).toBe(2);
    expect(await db.auditLog.count()).toBe(0);
  });

  test("bad details are refused in plain words", async () => {
    const o = actorOf(owner);
    expect(await createOutlet(o, { ...TAMPINES, postalCode: "52852" })).toEqual({ ok: false, error: "Enter a 6-digit postal code." });
    expect(await createOutlet(o, { ...TAMPINES, addressLines: "  " })).toEqual({ ok: false, error: "Enter the street address." });
    expect(await createOutlet(o, { ...TAMPINES, hours: hours(["Monday"], "18:00", "10:00") })).toEqual({
      ok: false,
      error: "Each day must close after it opens.",
    });
    expect(await createOutlet(o, { ...TAMPINES, hours: hours(["Monday"], "9am", "18:00") })).toEqual({
      ok: false,
      error: "Enter opening times as HH:MM, for example 12:00.",
    });
    expect(await createOutlet(o, { ...TAMPINES, shortName: "yishun" })).toEqual({ ok: false, error: "Yishun already uses that short name." });
    expect(await db.outlet.count()).toBe(2);
  });

  test("an edit is audited with its before and after; saving with no change writes nothing", async () => {
    const o = actorOf(owner);
    const edit = {
      id: YISHUN,
      name: "Yishun",
      shortName: "Yishun",
      addressLines: "236 Yishun Ring Road",
      postalCode: "760236",
      hours: hours(["Monday"], "12:00", "19:00"),
    };
    expect(await updateOutlet(o, edit)).toEqual({ ok: true });
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "outlet.updated", entityId: YISHUN } });
    expect((log.before as { hours: object }).hours).toHaveProperty("Saturday");
    expect((log.after as { hours: object }).hours).toEqual({ Monday: { opens: "12:00", closes: "19:00" } });
    expect(await updateOutlet(o, edit)).toEqual({ ok: true });
    expect(await db.auditLog.count({ where: { action: "outlet.updated" } })).toBe(1);
  });

  test("closing hides the outlet from shoppers and keeps it; reopening brings it back; both audited", async () => {
    const o = actorOf(owner);
    expect(await closeOutlet(o, { id: YISHUN })).toEqual({ ok: true });
    expect((await activeOutlets()).map((x) => x.id)).toEqual([CHANGI_ROAD]);
    expect((await allOutlets()).map((x) => [x.id, x.active])).toEqual([
      [CHANGI_ROAD, true],
      [YISHUN, false],
    ]);
    expect(await reopenOutlet(o, { id: YISHUN })).toEqual({ ok: true });
    expect((await activeOutlets()).map((x) => x.id)).toEqual([CHANGI_ROAD, YISHUN]);
    expect((await db.auditLog.findMany({ where: { entityType: "outlet" }, orderBy: { createdAt: "asc" } })).map((l) => l.action)).toEqual([
      "outlet.closed",
      "outlet.reopened",
    ]);
  });

  test("the last open outlet can't be closed", async () => {
    const o = actorOf(owner);
    expect(await closeOutlet(o, { id: YISHUN })).toEqual({ ok: true });
    expect(await closeOutlet(o, { id: CHANGI_ROAD })).toEqual({ ok: false, error: "This is the only open outlet. Open or add another one first." });
  });

  test("an outlet with a collection still to be collected can't be closed", async () => {
    const c = await db.customer.create({ data: { email: "c@example.com", name: "Pat" } });
    await db.order.create({
      data: {
        number: "CF-10001",
        customerId: c.id,
        contactEmail: c.email,
        contactName: c.name,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        fulfilmentMethod: "COLLECTION",
        collectionOutletId: YISHUN,
        subtotalCents: 100,
        totalCents: 100,
      },
    });
    expect(await closeOutlet(actorOf(owner), { id: YISHUN })).toEqual({ ok: false, error: "1 order is to be collected there (CF-10001)." });
    await db.order.update({ where: { number: "CF-10001" }, data: { fulfilmentStatus: "COLLECTED", status: "COMPLETED" } });
    expect(await closeOutlet(actorOf(owner), { id: YISHUN })).toEqual({ ok: true });
  });

  test("the refusal names what an outlet still holds", () => {
    expect(holdingsMessage("Yishun", { corals: [], stock: [] })).toBeNull();
    expect(holdingsMessage("Yishun", { corals: ["CF-SPS-0142"], stock: [{ label: "Reef Salt (7 kg)", onHand: 4, reserved: 1 }] })).toBe(
      "Yishun still holds 1 coral (CF-SPS-0142) and stock of 1 size (Reef Salt (7 kg): 4, 1 in checkouts). Move them to another outlet first.",
    );
  });

  test("the Outlets page lists every outlet with its address, hours and what it holds", async () => {
    PAGE.actor = actorOf(owner);
    await closeOutlet(actorOf(owner), { id: YISHUN });
    const html = renderToStaticMarkup(await OutletsPage());
    expect(html).toContain("Changi Road (Hexacube)");
    expect(html).toContain("160 Changi Road, #B1-04 Hexacube, Singapore 419728");
    expect(html).toContain("Monday to Saturday, 12pm to 7pm. Closed on Sunday");
    expect(html).toContain("Closed</span>");
    expect(html).toContain("Reopen");
    expect(html).toContain("Add outlet");
  });
});
