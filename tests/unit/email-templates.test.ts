import { createServer, type IncomingMessage } from "node:http";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { storeAddress, storeSummary } from "@/lib/stores";
import { FOUNDING as stores } from "./outlet-fixtures";
import type { OrderEmailPayload } from "@/modules/checkout/order-email";
import { isEmailTemplate, renderEmail as render, renderOutboxEmail as renderOutbox, type ShopContact } from "@/modules/email/templates";
import { isValidRecipient, logTransport, logTransportWarning, resendTransport } from "@/modules/email/transport";

/** The shop's phone and email come from the Store details (owner-controls Task 7); the worker passes them in. */
const CONTACT: ShopContact = { phone: "+65 6123 4567", email: "shop@example.com" };
const renderEmail = (t: Parameters<typeof render>[0], p: OrderEmailPayload) => render(t, p, CONTACT);
const renderOutboxEmail = (t: string, p: unknown) => renderOutbox(t, p, CONTACT);

const payload = (over: Partial<OrderEmailPayload> = {}): OrderEmailPayload => ({
  number: "CF-10043",
  placedAt: "2026-12-01T03:00:00.000Z",
  paidAt: "2026-12-01T03:05:00.000Z",
  customer: { name: "Sam Tan", email: "sam@example.com", phone: "8123 4567" },
  items: [
    { title: "Fox Flame Acropora", code: "CF-SPS-0142", size: null, qty: 1, unitCents: 12_000, lineCents: 12_000 },
    { title: "Reef Salt", code: null, size: "20 kg", qty: 2, unitCents: 4_500, lineCents: 9_000 },
  ],
  subtotalCents: 21_000,
  deliveryFeeCents: 1_500,
  totalCents: 22_500,
  currency: "SGD",
  fulfilment: {
    method: "DELIVERY",
    date: "2026-12-03",
    window: "12:00 – 16:00",
    address: { recipient: "Sam Tan", phone: "8123 4567", postalCode: "238801", street: "1 Orchard Road", building: null, unit: "#01-01" },
  },
  customerNote: null,
  reviewReason: null,
  outlets: stores.map(storeSummary),
  ...over,
});

describe("email templates", () => {
  test("templates show items, method and total, and escape customer text", () => {
    const c = renderEmail("order-confirmation", payload());
    expect(c.subject).toBe("Your order CF-10043 is confirmed");
    const o = renderEmail("order-new-owner", payload());
    expect(o.subject).toBe("New order CF-10043");
    for (const m of [c, o])
      for (const part of [m.html, m.text]) {
        expect(part).toContain("Fox Flame Acropora");
        expect(part).toContain("CF-SPS-0142");
        expect(part).toContain("20 kg");
        expect(part).toContain("S$120.00");
        expect(part).toContain("S$45.00");
        expect(part).toContain("S$90.00");
        expect(part).toContain("S$210.00");
        expect(part).toContain("S$15.00");
        expect(part).toContain("S$225.00");
        expect(part).toContain("238801");
        expect(part).toContain("12:00 – 16:00");
        expect(part).toContain("3 Dec 2026");
        expect(part.replace("<!doctype html>", "")).not.toContain("!");
      }
    expect(c.html).not.toMatch(/<img|<script|<link/i);
    // The customer email shows the shop's phone and email it was given (the Store details).
    expect(c.text).toContain("Phone: +65 6123 4567");
    expect(c.text).toContain("Email: shop@example.com");

    const collect = renderEmail(
      "order-confirmation",
      payload({ fulfilment: { method: "COLLECTION", date: "2026-12-03", window: "16:00 – 20:00" }, deliveryFeeCents: 0, totalCents: 21_000 }),
    );
    expect(collect.text).toContain("Collect in store");
    // Queued before the shopper chose an outlet (no collectFrom): the outlets are listed. Never "to be confirmed".
    expect(collect.text).toContain("One of our outlets:");
    for (const s of stores) expect(collect.text).toContain(storeAddress(s));
    expect(collect.text).not.toMatch(/Store to be confirmed/);
    expect(collect.text).toContain("16:00 – 20:00");

    // The outlet chosen at checkout (outlets design, decision 5): its name, address and hours.
    const atYishun = renderEmail(
      "order-confirmation",
      payload({
        fulfilment: { method: "COLLECTION", date: "2026-12-03", window: "16:00 – 19:00" },
        collectFrom: { name: "Yishun", address: storeAddress(stores[1]!), hours: ["Monday to Saturday, 12pm to 7pm", "Closed on Sunday"] },
      }),
    );
    for (const part of [atYishun.text, atYishun.html]) {
      expect(part).toContain("Collect from");
      expect(part).toContain("236 Yishun Ring Road, Singapore 760236");
      expect(part).toContain("Closed on Sunday");
      expect(part).not.toContain("One of our outlets:");
    }

    const nasty = `<script>alert(1)</script> "&<>'`;
    const evil = renderEmail(
      "order-new-owner",
      payload({
        customer: { name: nasty, email: "sam@example.com", phone: null },
        customerNote: nasty,
        items: [{ title: nasty, code: null, size: nasty, qty: 1, unitCents: 100, lineCents: 100 }],
        fulfilment: {
          method: "DELIVERY",
          date: "2026-12-03",
          window: "12:00 – 16:00",
          address: { recipient: nasty, phone: null, postalCode: "238801", street: nasty, building: nasty, unit: nasty },
        },
        reviewReason: nasty,
      }),
    );
    expect(evil.html).not.toContain("<script>");
    expect(evil.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &quot;&amp;&lt;&gt;&#39;");
    const evilC = renderEmail("order-confirmation", payload({ customer: { name: nasty, email: "a@b.co", phone: null }, customerNote: nasty }));
    expect(evilC.html).not.toContain("<script>");
  });

  test("lines inside a block break with <br>, each line escaped on its own; no pre-wrap", () => {
    const o = renderEmail("order-new-owner", payload({ customer: { name: "Sam <b>Tan</b>", email: "sam@example.com", phone: "8123 4567" } }));
    expect(o.html).toContain("Sam &lt;b&gt;Tan&lt;/b&gt;<br>sam@example.com<br>8123 4567");
    expect(o.html).not.toContain("pre-wrap");
    expect(o.text).toContain("Sam <b>Tan</b>\nsam@example.com\n8123 4567");
    const c = renderEmail("order-confirmation", payload());
    expect(c.html).toContain(`Phone: ${CONTACT.phone}<br>Email: ${CONTACT.email}`);
  });

  test("the review reason shows in the owner email only", () => {
    const p = payload({ reviewReason: "Paid after the hold expired; items were still available" });
    expect(renderEmail("order-new-owner", p).html).toContain("Paid after the hold expired");
    expect(renderEmail("order-new-owner", p).text).toContain("Paid after the hold expired");
    const c = renderEmail("order-confirmation", p);
    expect(c.html + c.text).not.toContain("Paid after the hold expired");
    expect(renderEmail("order-new-owner", payload()).text).not.toContain("Needs a look");
  });

  test("a review notice to the owner says what needs a look and what was actually paid", () => {
    const twice = renderEmail(
      "order-new-owner",
      payload({ reviewReason: "Paid twice; one payment needs a refund", reviewFor: "Paid twice; one payment needs a refund", paidCents: 22_500 }),
    );
    expect(twice.subject).toBe("Order CF-10043 needs a look");
    expect(twice.text).toContain("Needs a look\nPaid twice; one payment needs a refund");
    expect(twice.text).toContain("Paid S$225.00 on");
    // An amount that doesn't match: the email shows what HitPay took, not the order total.
    const short = renderEmail(
      "order-new-owner",
      payload({ reviewReason: "Paid amount doesn't match the order total", reviewFor: "Paid amount doesn't match the order total", paidCents: 100 }),
    );
    expect(short.text).toContain("Paid S$1.00 on");
    expect(short.text).toContain("Order total S$225.00");
    const unread = renderEmail("order-new-owner", payload({ reviewReason: "x", reviewFor: "x", paidCents: null }));
    expect(unread.text).toContain("A payment came in on");
    expect(unread.text).toContain("its amount couldn't be read");
    // A new order keeps its subject.
    expect(renderEmail("order-new-owner", payload()).subject).toBe("New order CF-10043");
  });

  test("a payment that came too late: the customer is told it will be refunded, never shown the owner's note", () => {
    const p = payload({ reviewReason: "Paid after the hold expired; some items were sold — refund needed", paidCents: 22_500 });
    const late = renderEmail("order-paid-late", p);
    expect(late.subject).toBe("We received your payment for CF-10043");
    expect(late.text).toContain("Hi Sam Tan,");
    expect(late.text).toContain("We received your payment of S$225.00 for order CF-10043 after its hold had ended");
    expect(late.text).toContain("some of its items had sold");
    expect(late.text).toContain("We'll refund your payment.");
    expect(late.text).toContain(CONTACT.email);
    expect(late.html + late.text).not.toContain("refund needed");
    expect(late.html).toContain("We&#39;ll refund your payment.");
  });

  test("ready for collection: where and when to collect, the items, and the shop's details", () => {
    const p = payload({ fulfilment: { method: "COLLECTION", date: "2026-12-03", window: "12:00 – 16:00" }, customerNote: "<b>side door</b>" });
    const m = renderEmail("ready-for-collection", p);
    expect(m.subject).toBe("Your order CF-10043 is ready for collection");
    for (const part of [m.html, m.text]) {
      expect(part).toContain("CF-SPS-0142");
      expect(part).toContain("3 Dec 2026");
      for (const s of stores) expect(part).toContain(storeAddress(s));
      expect(part).toContain("Monday to Saturday, 12pm to 7pm");
      expect(part).toContain(CONTACT.phone);
    }
    expect(m.text).toContain("Hi Sam Tan,");
    expect(m.html).not.toContain("<b>side door</b>");
    expect(m.html).not.toMatch(/<img|<script|<link/i);
  });

  test("out for delivery: the address it's going to", () => {
    const m = renderEmail("out-for-delivery", payload({ customer: { name: "Sam <i>Tan</i>", email: "sam@example.com", phone: null } }));
    expect(m.subject).toBe("Your order CF-10043 is out for delivery");
    for (const part of [m.html, m.text]) {
      expect(part).toContain("1 Orchard Road");
      expect(part).toContain("238801");
      expect(part).toContain("CF-SPS-0142");
    }
    expect(m.html).toContain("Sam &lt;i&gt;Tan&lt;/i&gt;");
  });

  test("cancelled: a paid order is told it will be refunded, an unpaid one that nothing was charged", () => {
    const paid = renderEmail("order-cancelled", payload({ paidCents: 22_500, refundableCents: 22_500 }));
    expect(paid.subject).toBe("Your order CF-10043 has been cancelled");
    expect(paid.text).toContain("We have cancelled your order CF-10043.");
    expect(paid.text).toContain("We'll refund the S$225.00 you paid");
    expect(paid.text).toContain(CONTACT.phone);
    // Queued before refundableCents existed: nothing refunded yet.
    expect(renderEmail("order-cancelled", payload({ paidCents: 22_500 })).text).toContain("We'll refund the S$225.00 you paid");
    const unpaid = renderEmail("order-cancelled", payload({ paidCents: 0, refundableCents: 0 }));
    expect(unpaid.text).toContain("It wasn't paid, so nothing was charged.");
    expect(unpaid.text).not.toMatch(/refund/i);
  });

  test("cancelled: says what was refunded already and what is still to come", () => {
    // Refunded in full before the cancel (Needs review, "Refunded in HitPay"): no promise of more money.
    const all = renderEmail("order-cancelled", payload({ paidCents: 22_500, refundableCents: 0 }));
    // (The HTML copy escapes the apostrophe.)
    for (const part of [all.text, all.html.replaceAll("&#39;", "'")]) {
      expect(part).toContain("We've refunded S$225.00.");
      expect(part).not.toContain("We'll refund");
    }
    // A partial refund first: what was refunded, and the rest.
    const part = renderEmail("order-cancelled", payload({ paidCents: 22_500, refundableCents: 12_500 }));
    for (const text of [part.text, part.html.replaceAll("&#39;", "'")]) {
      expect(text).toContain("We've refunded S$100.00.");
      expect(text).toContain("We'll refund the remaining S$125.00.");
      expect(text).not.toContain("S$225.00 you paid");
    }
  });

  test("paid late: a cancelled order says so instead of items having sold", () => {
    const sold = renderEmail("order-paid-late", payload({ paidCents: 22_500 }));
    expect(sold.text).toContain("after its hold had ended, and by then some of its items had sold. We'll refund your payment.");
    const cancelled = renderEmail("order-paid-late", payload({ paidCents: 22_500, lateBecause: "cancelled" }));
    expect(cancelled.text).toContain("We received your payment of S$225.00 for order CF-10043 after the order had been cancelled. We'll refund your payment.");
    expect(cancelled.text).not.toContain("items had sold");
  });

  test("a member discount shows on customer and owner emails; old payloads have no row", () => {
    const member = payload({ subtotalCents: 16_300, totalCents: 16_170, memberDiscount: { ratePercent: 10, code: "TAN88", cents: 1_630 } });
    for (const t of ["order-confirmation", "ready-for-collection", "out-for-delivery", "order-cancelled"] as const) {
      const c = renderEmail(t, member);
      for (const part of [c.html, c.text]) {
        expect(part, t).toContain("Member discount (10%)");
        expect(part, t).toContain("−S$16.30");
        expect(part, t).not.toContain("TAN88");
      }
    }
    const o = renderEmail("order-new-owner", member);
    for (const part of [o.html, o.text]) {
      expect(part).toContain("Member discount, code TAN88 (10%)");
      expect(part).toContain("−S$16.30");
    }
    // The row sits between Subtotal and Delivery.
    const text = renderEmail("order-confirmation", member).text;
    expect(text.indexOf("Subtotal:")).toBeLessThan(text.indexOf("Member discount (10%): −S$16.30"));
    expect(text.indexOf("Member discount (10%)")).toBeLessThan(text.indexOf("Delivery:"));
    // A payload without memberDiscount (no code, or queued before memberships) renders exactly as before.
    for (const t of ["order-confirmation", "order-new-owner"] as const) {
      const plain = renderEmail(t, payload());
      expect(plain.html).not.toContain("Member discount");
      expect(plain.text).not.toContain("Member discount");
      expect(renderEmail(t, payload({ memberDiscount: undefined }))).toEqual(plain);
    }
  });

  test("an unknown template is refused", () => {
    expect(() => renderEmail("nope" as never, payload())).toThrow(/template/i);
  });
});

describe("recipients", () => {
  test("only syntactically valid addresses pass", () => {
    expect(isValidRecipient("orders@coralfanatics.com.sg")).toBe(true);
    expect(isValidRecipient("a+b@example.co")).toBe(true);
    for (const bad of ["Email to be confirmed", "", "a@b", "a b@c.com", "@x.com", "a@@x.com", "<a@x.com>"]) expect(isValidRecipient(bad)).toBe(false);
  });
});

describe("transports", () => {
  const msg = {
    id: "cx1",
    to: "sam@example.com",
    subject: "Your order CF-10043 is confirmed",
    html: "<p>Hi</p>",
    text: "Hi",
    template: "order-confirmation",
    order: "CF-10043",
  };
  afterEach(() => vi.restoreAllMocks());

  test("the log transport writes .html and .txt files and logs the recipient domain only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "emails-"));
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await logTransport({ dir }).send(msg);
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(2);
    expect(files[0]).toMatch(/^\d{4}-\d\d-\d\dT.*-order-confirmation-CF-10043\.html$/);
    expect(files[1]).toMatch(/\.txt$/);
    expect(readFileSync(join(dir, files[0]!), "utf8")).toContain("<p>Hi</p>");
    const line = log.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(line).toContain("order-confirmation");
    expect(line).toContain("CF-10043");
    expect(line).toContain("example.com");
    expect(line).not.toContain("sam@");
  });

  test("the resend transport posts JSON with a bearer key, and an error never carries the key", async () => {
    const seen: { url?: string; auth?: string; idem?: string; body?: Record<string, unknown> }[] = [];
    let status = 200;
    const server = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seen.push({
          url: req.url,
          auth: req.headers.authorization,
          idem: req.headers["idempotency-key"] as string,
          body: JSON.parse(Buffer.concat(chunks).toString()),
        });
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ message: "secret-key-123 is bad" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const t = resendTransport({ apiKey: "secret-key-123", from: "Shop <o@x.sg>", baseUrl: `http://127.0.0.1:${port}` });
    try {
      await t.send(msg);
      expect(seen[0]).toMatchObject({ url: "/emails", auth: "Bearer secret-key-123", idem: "cx1" });
      expect(seen[0]!.body).toEqual({ from: "Shop <o@x.sg>", to: ["sam@example.com"], subject: msg.subject, html: "<p>Hi</p>", text: "Hi" });
      status = 422;
      const err = await t.send(msg).then(
        () => null,
        (e: Error) => e,
      );
      expect(err?.message).toContain("422");
      expect(`${err?.name} ${err?.message}`).not.toContain("secret-key-123");
    } finally {
      server.close();
    }
  });
});

/** Deliverable 9 §3's lockout notification (security review M2): to the Owners, about one admin account. */
describe("the failed sign-ins email", () => {
  const alert = { role: "Staff", account: "s***@example.com", failures: 10, minutes: 15, at: "2026-12-01T06:30:00.000Z" };

  test("names the role and the masked account, says what happened and what to do, in plain words", () => {
    expect(isEmailTemplate("sign-in-alert")).toBe(true);
    const m = renderOutboxEmail("sign-in-alert", alert);
    expect(m.subject).toBe("Several failed sign-ins for the Staff account s***@example.com");
    expect(m.text).toContain("10 wrong passwords or codes in 15 minutes");
    expect(m.text).toContain("1 Dec 2026, 2:30 pm (Singapore time)");
    expect(m.text).toContain("Sign-in for this account is paused until 15 minutes after the last failed try.");
    expect(m.html).toContain("s***@example.com");
    expect(m.html).not.toMatch(/<a |<img |https?:/);
  });

  test("escapes what it shows and refuses a payload that isn't an alert", () => {
    const m = renderOutboxEmail("sign-in-alert", { ...alert, role: "<b>Staff</b>" });
    expect(m.html).not.toContain("<b>Staff</b>");
    expect(() => renderOutboxEmail("sign-in-alert", { role: "Staff" })).toThrow(/payload/i);
    expect(() => renderOutboxEmail("nope", alert)).toThrow(/template/i);
  });

  test("order templates still render through the outbox entry point", () => {
    expect(renderOutboxEmail("order-new-owner", payload()).subject).toBe("New order CF-10043");
    expect(isEmailTemplate("order-new-owner")).toBe(true);
    expect(isEmailTemplate("nope")).toBe(false);
  });
});

/** Final review: a production worker that would only write emails to files says so once, at start-up. */
describe("the production start-up line for EMAIL_TRANSPORT=log", () => {
  test("only in production, only for log, and with no setting values in it", () => {
    expect(logTransportWarning("production", "log")).toBe(
      "[worker] EMAIL_TRANSPORT is log in production: emails are written to .emails/ files, not sent. Set EMAIL_TRANSPORT=resend and RESEND_API_KEY to send them.",
    );
    expect(logTransportWarning("production", "resend")).toBeNull();
    expect(logTransportWarning("development", "log")).toBeNull();
    expect(logTransportWarning(undefined, "log")).toBeNull();
  });
});
