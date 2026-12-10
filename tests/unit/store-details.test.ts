import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fulfilment } from "@/config/placeholders";

/**
 * Store details (owner-controls design, Part 2): the Owner's saved values over the code defaults, field by field. An
 * empty row reads as today's shop; a stored field that can't be read falls back on its own; the form refuses unsafe or
 * malformed values with plain messages.
 */
vi.mock("next/server", () => ({ connection: async () => {} }));
// The read module's database client is never reached here: every read is handed in.
vi.mock("@/lib/db", () => ({ prisma: {} }));

const { DEFAULT_STORE_DETAILS, deliveryFeeText, fulfilmentTexts, readStored, storeDetailsForm, toForm, whatsappLink, withDefaults } =
  await import("@/modules/store-details/rules");
const { storeDetailsIfAvailable } = await import("@/modules/store-details/read");

const blank = toForm({});
const form = (over: object) => storeDetailsForm.safeParse({ ...blank, ...over });
const refused = (over: object) => {
  const r = form(over);
  return r.success ? null : r.error.issues[0]?.message;
};

describe("store details", () => {
  test("an empty row reads as today's shop exactly", () => {
    expect(withDefaults({})).toEqual(DEFAULT_STORE_DETAILS);
    expect(DEFAULT_STORE_DETAILS).toMatchObject({
      phone: "Phone to be confirmed",
      email: "Email to be confirmed",
      whatsapp: null,
      social: [],
      deliveryDays: null,
      deliverySlots: ["12:00 – 16:00", "16:00 – 20:00"],
      deliveryFee: { feeCents: 1500, freeFromCents: 20000 },
      saved: [],
    });
    expect(DEFAULT_STORE_DETAILS.policy.collectionHold).toBe("7 days");
    const texts = fulfilmentTexts(DEFAULT_STORE_DETAILS);
    expect(texts.collection).toEqual(fulfilment.collection);
    expect(texts.delivery).toEqual(fulfilment.delivery);
    expect(texts.deliveryDryGoods).toEqual(fulfilment.deliveryDryGoods);
    // A blank form stores nothing.
    expect(form({})).toEqual({ success: true, data: {} });
  });

  test("each field falls back on its own", () => {
    const stored = readStored({
      phone: 5,
      email: "shop@example.com",
      deliverySlots: "x",
      deliveryFeeCents: -1,
      freeFromCents: 30000,
      social: [{ label: "X", href: "javascript:alert(1)" }],
      dpo: "A. Tan",
    });
    expect(stored).toEqual({ email: "shop@example.com", freeFromCents: 30000, dpo: "A. Tan" });
    const d = withDefaults(stored);
    expect([...d.saved].sort()).toEqual(["dpo", "email", "freeFromCents"]);
    expect(d.phone).toBe("Phone to be confirmed");
    expect(d.deliveryFee).toEqual({ feeCents: 1500, freeFromCents: 30000 });
    expect(d.policy.dpo).toBe("A. Tan");
    for (const junk of [null, undefined, "store", 7, [1, 2]]) expect(readStored(junk)).toEqual({});
  });

  test("the form refuses unsafe or malformed contact details", () => {
    expect(refused({ social: [{ label: "Site", href: "http://x.sg" }] })).toBe("Each link must start with https://.");
    expect(refused({ social: [{ label: "Site", href: "javascript:alert(1)" }] })).toBe("Each link must start with https://.");
    expect(refused({ email: "shop @example.com" })).toBe("Enter an email address like shop@example.com.");
    expect(refused({ phone: "call us" })).toBe("Enter a phone number using digits, spaces, + and -.");
    expect(refused({ whatsapp: "wa.me/6591234567" })).toBe("Enter the WhatsApp number using digits, spaces, + and -.");
    expect(refused({ social: [{ label: "", href: "https://instagram.com/x" }] })).toBe("Give each link a short name, e.g. Instagram.");
    const six = Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, href: `https://x.sg/${i}` }));
    expect(refused({ social: six })).toBe("Add up to 5 social links.");
    expect(refused({ legalName: "x".repeat(121) })).toBe("Keep it under 120 characters.");
    // Trimmed, lower-cased, rows left blank dropped.
    const ok = form({
      phone: " +65 6123 4567 ",
      email: " Shop@Example.com ",
      social: [
        { label: " Instagram ", href: " https://instagram.com/coralfanatics " },
        { label: " ", href: "" },
      ],
    });
    expect(ok).toEqual({
      success: true,
      data: { phone: "+65 6123 4567", email: "shop@example.com", social: [{ label: "Instagram", href: "https://instagram.com/coralfanatics" }] },
    });
  });

  test("slots are normalised and checked", () => {
    expect(form({ deliverySlots: ["12:00-16:00", "", "16:00 –20:00"] })).toEqual({
      success: true,
      data: { deliverySlots: ["12:00 – 16:00", "16:00 – 20:00"] },
    });
    const slotMessage = "Write each time as 12:00 – 16:00, with the start before the end.";
    expect(refused({ deliverySlots: ["16:00 – 12:00"] })).toBe(slotMessage);
    expect(refused({ deliverySlots: ["noon"] })).toBe(slotMessage);
    expect(refused({ deliverySlots: ["24:00 – 25:00"] })).toBe(slotMessage);
    expect(refused({ deliverySlots: Array.from({ length: 7 }, (_, i) => `1${i}:00 – 1${i}:30`) })).toBe("Add 1 to 6 delivery times.");
  });

  test("money is dollars in, cents stored, within range", () => {
    expect(form({ deliveryFee: "15.50" })).toEqual({ success: true, data: { deliveryFeeCents: 1550 } });
    expect(refused({ deliveryFee: "200.01" })).toBe("Enter the delivery fee in dollars, from 0 to 200.");
    expect(refused({ deliveryFee: "fifteen" })).toBe("Enter the delivery fee in dollars, from 0 to 200.");
    expect(form({ freeFrom: "0" })).toEqual({ success: true, data: { freeFromCents: 0 } });
    expect(refused({ freeFrom: "5000.01" })).toBe("Enter the free-delivery amount in dollars, from 0 to 5,000 (0 means never free).");
    expect(form({ deliveryFee: "18", freeFrom: "250" })).toEqual({ success: true, data: { deliveryFeeCents: 1800, freeFromCents: 25000 } });
    // Back to the form as dollars text.
    expect(toForm({ deliveryFeeCents: 1550, freeFromCents: 20000 })).toMatchObject({ deliveryFee: "15.50", freeFrom: "200" });
  });

  test("delivery texts follow the fee and days", () => {
    expect(deliveryFeeText({ feeCents: 1500, freeFromCents: 20000 })).toBe("S$15, free from S$200");
    expect(deliveryFeeText({ feeCents: 1500, freeFromCents: 0 })).toBe("S$15");
    expect(deliveryFeeText({ feeCents: 0, freeFromCents: 20000 })).toBe("free");
    expect(deliveryFeeText({ feeCents: 1850, freeFromCents: 500000 })).toBe("S$18.50, free from S$5,000");
    const d = withDefaults({ deliveryDays: "Tuesdays and Fridays" });
    const texts = fulfilmentTexts(d);
    expect(texts.delivery.detail).toBe("Scheduled livestock delivery: S$15, free from S$200. Delivery days: Tuesdays and Fridays.");
    expect(texts.deliveryDryGoods.detail).toBe("Delivered to your door: S$15, free from S$200. Delivery days: Tuesdays and Fridays.");
  });
});

describe("store details: small fixes from the final review", () => {
  test("a WhatsApp number without its country code is taken as a Singapore number", () => {
    expect(whatsappLink("9123 4567")).toBe("https://wa.me/6591234567");
    expect(whatsappLink("8123-4567")).toBe("https://wa.me/6581234567");
    expect(whatsappLink("+65 9123 4567")).toBe("https://wa.me/6591234567");
    expect(whatsappLink("65 9123 4567")).toBe("https://wa.me/6591234567");
    expect(whatsappLink("+60 12 345 6789")).toBe("https://wa.me/60123456789");
    // A local landline isn't a WhatsApp mobile: its digits are kept as typed.
    expect(whatsappLink("6123 4567")).toBe("https://wa.me/61234567");
  });

  test("delivery days ending in a full stop don't print two", () => {
    expect(form({ deliveryDays: " Tuesdays and Fridays. " })).toEqual({ success: true, data: { deliveryDays: "Tuesdays and Fridays" } });
    // Only full stops is a blank: the field reads its default.
    expect(form({ deliveryDays: ". ." })).toEqual({ success: true, data: {} });
    // A value already stored with its full stop reads without it.
    const stored = readStored({ deliveryDays: "Tuesdays and Fridays.." });
    expect(stored).toEqual({ deliveryDays: "Tuesdays and Fridays" });
    expect(readStored({ deliveryDays: "." })).toEqual({});
    const texts = fulfilmentTexts(withDefaults(stored));
    expect(texts.delivery.detail).toBe("Scheduled livestock delivery: S$15, free from S$200. Delivery days: Tuesdays and Fridays.");
    expect(fulfilmentTexts(withDefaults({ deliveryDays: "Tuesdays." })).delivery.detail).not.toContain("..");
  });
});

describe("store details with the database down", () => {
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(async () => {
    await storeDetailsIfAvailable(async () => DEFAULT_STORE_DETAILS); // back to working, for the next test
    vi.restoreAllMocks();
  });

  test("the page falls back to the code defaults when the database is down", async () => {
    const down = () => Promise.reject(new Error("down"));
    expect(await storeDetailsIfAvailable(down)).toEqual(DEFAULT_STORE_DETAILS);
    expect(await storeDetailsIfAvailable(down)).toEqual(DEFAULT_STORE_DETAILS);
    expect(errors).toHaveBeenCalledTimes(1);
    const saved = withDefaults({ phone: "+65 6123 4567" });
    expect(await storeDetailsIfAvailable(async () => saved)).toEqual(saved);
  });
});
