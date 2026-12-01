import { createServer, type IncomingMessage } from "node:http";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { store } from "@/config/placeholders";
import type { OrderEmailPayload } from "@/modules/checkout/order-email";
import { renderEmail } from "@/modules/email/templates";
import { isValidRecipient, logTransport, resendTransport } from "@/modules/email/transport";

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
    // The customer email shows the shop's contact details, with unconfirmed ones still marked.
    expect(c.text).toContain(store.phone);
    expect(c.text).toContain(store.email);

    const collect = renderEmail(
      "order-confirmation",
      payload({ fulfilment: { method: "COLLECTION", date: "2026-12-03", window: "16:00 – 20:00" }, deliveryFeeCents: 0, totalCents: 21_000 }),
    );
    expect(collect.text).toContain("Collect in store");
    expect(collect.text).toContain(store.address);
    expect(collect.text).toContain("16:00 – 20:00");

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
    expect(c.html).toContain(`Phone: ${store.phone}<br>Email: ${store.email}`);
  });

  test("the review reason shows in the owner email only", () => {
    const p = payload({ reviewReason: "Paid after the hold expired; items were still available" });
    expect(renderEmail("order-new-owner", p).html).toContain("Paid after the hold expired");
    expect(renderEmail("order-new-owner", p).text).toContain("Paid after the hold expired");
    const c = renderEmail("order-confirmation", p);
    expect(c.html + c.text).not.toContain("Paid after the hold expired");
    expect(renderEmail("order-new-owner", payload()).text).not.toContain("Needs a look");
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
