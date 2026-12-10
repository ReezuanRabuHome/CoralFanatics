import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Actor } from "@/modules/auth/session";
import { actorOf, createUser, db, resetData } from "./helpers";

// The page checks its own permission through requirePermission; here it is handed the actor under test.
const PAGE = vi.hoisted(() => ({ actor: null as unknown as Actor }));
vi.mock("@/modules/auth/session", async (real) => ({ ...(await real<object>()), requirePermission: async () => PAGE.actor }));
// The form uses the router; there is none when rendering to a string here.
vi.mock("next/navigation", async (real) => ({ ...(await real<object>()), useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }) }));
// Shop pages wait for a request with connection(); there is none when rendering to a string here.
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));

import SettingsPage from "@/app/admin/(app)/settings/page";
import PolicyPage from "@/app/(store)/policies/[slug]/page";
import { livestockTermsAccepted, livestockTermsText } from "@/modules/policies/content";
import { notificationRecipients, shopAddresses } from "@/modules/settings/notifications";
import { NO_SETTINGS } from "@/modules/settings/service";
import { getStoreDetails, readStoreDetails } from "@/modules/store-details/read";
import { DEFAULT_STORE_DETAILS, STORE_KEY, toForm } from "@/modules/store-details/rules";
import { storeDetailsForEdit, updateStoreDetails } from "@/modules/store-details/service";

/**
 * Store details (owner-controls design, Part 2): the Owner's saved values, stored as one Setting row over the code
 * defaults, each change audited with its before and after.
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
});

const blankForm = toForm({});
const audits = () => db.auditLog.findMany({ where: { action: "settings.store_details_changed" }, orderBy: { createdAt: "asc" } });
const row = async () => (await db.setting.findUnique({ where: { key: STORE_KEY } }))?.value ?? null;

describe("Store details", () => {
  test("with nothing saved the shop reads the code defaults", async () => {
    expect(await readStoreDetails()).toEqual(DEFAULT_STORE_DETAILS);
    expect(await storeDetailsForEdit(actorOf(owner))).toEqual({ ok: true, form: blankForm, details: DEFAULT_STORE_DETAILS });
  });

  test("the Owner saves details; they read back; one audit row has before and after", async () => {
    const r = await updateStoreDetails(actorOf(owner), {
      ...blankForm,
      phone: "+65 6123 4567",
      email: "Shop@Example.com",
      deliveryFee: "18",
      freeFrom: "250",
      deliverySlots: ["11:00 - 15:00"],
      returnsDays: "14 days",
    });
    expect(r.ok).toBe(true);
    const d = await readStoreDetails();
    expect(r).toEqual({ ok: true, details: d });
    expect(d).toEqual({
      ...DEFAULT_STORE_DETAILS,
      phone: "+65 6123 4567",
      email: "shop@example.com",
      deliveryFee: { feeCents: 1800, freeFromCents: 25000 },
      deliverySlots: ["11:00 – 15:00"],
      policy: { ...DEFAULT_STORE_DETAILS.policy, returnsDays: "14 days" },
      saved: expect.arrayContaining(["phone", "email", "deliveryFeeCents", "freeFromCents", "deliverySlots", "returnsDays"]),
    });
    expect(d.saved).toHaveLength(6);
    const stored = {
      phone: "+65 6123 4567",
      email: "shop@example.com",
      deliverySlots: ["11:00 – 15:00"],
      returnsDays: "14 days",
      deliveryFeeCents: 1800,
      freeFromCents: 25000,
    };
    expect(await row()).toEqual(stored);
    expect((await db.setting.findUnique({ where: { key: STORE_KEY } }))?.updatedBy).toBe(owner.id);
    const log = await audits();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorUserId: owner.id, entityType: "setting", entityId: "store", before: {}, after: stored });
    // The form shows what was saved, as typed values.
    const edit = await storeDetailsForEdit(actorOf(owner));
    expect(edit.ok && edit.form).toMatchObject({ phone: "+65 6123 4567", deliveryFee: "18", freeFrom: "250", deliverySlots: ["11:00 – 15:00"] });
  });

  test("saving the same values writes nothing", async () => {
    const input = { ...blankForm, phone: "+65 6123 4567", deliverySlots: ["12:00-16:00"], dpo: "A. Tan" };
    expect((await updateStoreDetails(actorOf(owner), input)).ok).toBe(true);
    // The same values, typed differently (spaces, a hyphen, a blank row), are the same row.
    const again = { ...blankForm, phone: "+65 6123 4567 ", deliverySlots: ["12:00 – 16:00", ""], dpo: " A. Tan " };
    expect((await updateStoreDetails(actorOf(owner), again)).ok).toBe(true);
    expect(await audits()).toHaveLength(1);
  });

  test("a blank field goes back to the default", async () => {
    await updateStoreDetails(actorOf(owner), { ...blankForm, phone: "+65 6123 4567", dpo: "A. Tan" });
    const r = await updateStoreDetails(actorOf(owner), { ...blankForm, phone: "", dpo: "A. Tan" });
    expect(r.ok).toBe(true);
    const d = await readStoreDetails();
    expect(d.phone).toBe("Phone to be confirmed");
    expect(d.saved).toEqual(["dpo"]);
    expect(await row()).toEqual({ dpo: "A. Tan" });
    const log = await audits();
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ before: { phone: "+65 6123 4567", dpo: "A. Tan" }, after: { dpo: "A. Tan" } });
  });

  test("Staff and the Developer are refused", async () => {
    for (const u of [staff, dev]) {
      expect(await updateStoreDetails(actorOf(u), { ...blankForm, phone: "+65 6123 4567" })).toEqual({ ok: false, error: NO_SETTINGS });
      expect(await storeDetailsForEdit(actorOf(u))).toEqual({ ok: false, error: NO_SETTINGS });
    }
    expect(await row()).toBeNull();
    expect(await audits()).toHaveLength(0);
  });

  test("a refused value saves nothing", async () => {
    await updateStoreDetails(actorOf(owner), { ...blankForm, phone: "+65 6123 4567" });
    const r = await updateStoreDetails(actorOf(owner), { ...blankForm, phone: "+65 6999 0000", social: [{ label: "Site", href: "http://x.sg" }] });
    expect(r).toEqual({ ok: false, error: "Each link must start with https://." });
    expect(await row()).toEqual({ phone: "+65 6123 4567" });
    expect(await audits()).toHaveLength(1);
  });

  test("a save is seen at once in this process", async () => {
    expect((await getStoreDetails()).phone).toBe("Phone to be confirmed");
    await updateStoreDetails(actorOf(owner), { ...blankForm, phone: "+65 6123 4567" });
    expect((await getStoreDetails()).phone).toBe("+65 6123 4567");
  });

  test("the Settings page shows the form with what was saved, the defaults as placeholders, and the fixed facts", async () => {
    await updateStoreDetails(actorOf(owner), { ...blankForm, phone: "+65 6123 4567", email: "orders@example.com", freeFrom: "250" });
    PAGE.actor = actorOf(owner);
    const page = renderToStaticMarkup((await SettingsPage()) as React.ReactElement);
    expect(page).toContain('id="settings-store-details"');
    expect(page).toContain('value="+65 6123 4567"');
    expect(page).toContain('value="250"');
    expect(page).toContain('placeholder="Legal entity to be confirmed"');
    expect(page).toContain('placeholder="7 days"');
    expect(page).toContain("Collection hold (Q18)");
    expect(page).toContain("0 means never free.");
    expect(page).toContain("Save store details");
    expect(page).toContain("Coral Fanatics is not GST-registered");
    expect(page).toContain("Change it in Outlets.");
    expect(page).toContain("Checkout hold");
    // With no Notifications recipients saved, the note names the shop email from Store details.
    expect(page).toContain("go to the shop email in Store details (“orders@example.com”).");
  });

  test("the shop's own emails go to the saved email when no recipients are saved", async () => {
    await updateStoreDetails(actorOf(owner), { ...blankForm, email: "shop@example.com" });
    expect(await notificationRecipients()).toEqual(["shop@example.com"]);
    expect(await shopAddresses()).toContain("shop@example.com");
    // Inside a transaction (the webhook's), the read is in it.
    expect(await db.$transaction((tx) => notificationRecipients(tx))).toEqual(["shop@example.com"]);
  });

  test("the livestock policy page shows the saved values, the same terms Pay hashes", async () => {
    await updateStoreDetails(actorOf(owner), { ...blankForm, email: "shop@example.com", livestockReportWindow: "24 hours" });
    const html = renderToStaticMarkup((await PolicyPage({ params: Promise.resolve({ slug: "livestock" }) })) as React.ReactElement);
    expect(html).toContain("within <strong>24 hours</strong> of delivery");
    expect(html).toContain("Send it to <strong>shop@example.com</strong>");
    expect(html).not.toContain("2 hours");
    // The contact line: the saved email in bold, the phone (not saved) still marked to be confirmed.
    expect(html).toMatch(/Questions\? Email <strong>shop@example.com<\/strong> or call <span data-tbc="[^"]*"[^>]*>Phone to be confirmed<\/span>/);
    // Every line of what Pay hashes (livestockTermsAccepted) after the summary is on the page.
    const d = await readStoreDetails();
    const [summary, ...page] = livestockTermsAccepted(d).split("\n");
    expect(summary).toBe(livestockTermsText(d));
    const text = html
      .replace(/<[^>]+>/g, "")
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
    for (const line of page) expect(text).toContain(line);
  });
});
