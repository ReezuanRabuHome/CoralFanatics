import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { verifySignature } from "@/modules/payments/signature";

// The fake is plain Node (CommonJS) so it can also run standalone.
const fake = createRequire(import.meta.url)("../fakes/hitpay-server.cjs") as {
  start(o: { port?: number; appWebhookUrl?: string; salt: string; apiKey: string }): Promise<{ url: string; close(): Promise<void> }>;
};

const API_KEY = "fake-api-key-for-tests";
const SALT = "fake-webhook-salt-for-tests";

type Received = { headers: http.IncomingHttpHeaders; raw: Buffer };
let app: http.Server;
let received: Received[] = [];
let appUrl = "";
const only = (): Received => {
  const r = received[0];
  if (!r) throw new Error("no webhook received");
  return r;
};
let fakeServer: { url: string; close(): Promise<void> };
let hitpay: typeof import("@/modules/payments/hitpay");

async function fakeJson(path: string, init?: RequestInit) {
  const r = await fetch(fakeServer.url + path, init);
  return r.json();
}

beforeAll(async () => {
  app = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received.push({ headers: req.headers, raw: Buffer.concat(chunks) });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/webhooks/hitpay`;
  fakeServer = await fake.start({ port: 0, appWebhookUrl: appUrl, salt: SALT, apiKey: API_KEY });
  // env is read lazily on first use, so set it before the client module touches it
  process.env.HITPAY_API_BASE = fakeServer.url;
  process.env.HITPAY_API_KEY = API_KEY;
  process.env.HITPAY_WEBHOOK_SALT = SALT;
  hitpay = await import("@/modules/payments/hitpay");
});

afterAll(async () => {
  await fakeServer.close();
  await new Promise((r) => app.close(r));
});

beforeEach(async () => {
  received = [];
  await fetch(fakeServer.url + "/test/reset", { method: "POST" });
});

const input = {
  amountCents: 59950,
  email: "buyer@example.test",
  name: "Test Buyer",
  orderNumber: "CF-10001",
  redirectUrl: "http://localhost:3000/checkout/return?order=CF-10001",
  expiresAt: new Date("2026-12-01T10:30:05Z"),
};

describe("createPaymentRequest", () => {
  test("creates a payment request with the documented headers and form fields", async () => {
    const out = await hitpay.createPaymentRequest(input);
    expect(out.status).toBe("pending");
    expect(out.id).toBeTruthy();
    expect(out.url).toContain(`/checkout/${out.id}`);

    const { requests } = await fakeJson("/test/requests");
    expect(requests).toHaveLength(1);
    const r = requests[0];
    expect(r).toBeDefined();
    expect(r.method).toBe("POST");
    expect(r.path).toBe("/v1/payment-requests");
    expect(r.headers["x-business-api-key"]).toBe(API_KEY);
    expect(r.headers["x-requested-with"]).toBe("XMLHttpRequest");
    expect(r.headers["content-type"]).toContain("application/x-www-form-urlencoded");
    expect(r.form).toEqual({
      amount: "599.50",
      currency: "SGD",
      email: "buyer@example.test",
      name: "Test Buyer",
      reference_number: "CF-10001",
      redirect_url: input.redirectUrl,
      expiry_date: "2026-12-01 18:30:05",
      purpose: "Coral Fanatics order CF-10001",
    });
  });

  test("a wrong API key is a PaymentStartError without the key in the message", async () => {
    const err = await hitpay.createPaymentRequest(input, { apiKey: "wrong-key-value-123" }).catch((e) => e);
    expect(err).toBeInstanceOf(hitpay.PaymentStartError);
    expect(err.message).not.toContain("wrong-key-value-123");
    expect(err.message).not.toContain(API_KEY);
  });

  test("a missing key fails closed before any request", async () => {
    await expect(hitpay.createPaymentRequest(input, { apiKey: undefined })).rejects.toBeInstanceOf(hitpay.PaymentStartError);
    const { requests } = await fakeJson("/test/requests");
    expect(requests).toHaveLength(0);
  });

  test("a non-2xx response is a PaymentStartError", async () => {
    await fakeJson("/test/mode", { method: "POST", body: JSON.stringify({ mode: "down" }) });
    const err = await hitpay.createPaymentRequest(input).catch((e) => e);
    expect(err).toBeInstanceOf(hitpay.PaymentStartError);
    expect(err.message).toMatch(/503|status/);
  });

  test("a network failure is a PaymentStartError", async () => {
    const f = await fake.start({ port: 0, salt: SALT, apiKey: API_KEY });
    const dead = f.url;
    await f.close();
    const err = await hitpay.createPaymentRequest(input, { baseUrl: dead, timeoutMs: 2000 }).catch((e) => e);
    expect(err).toBeInstanceOf(hitpay.PaymentStartError);
  });

  test("times out when HitPay is slow", async () => {
    await fakeJson("/test/mode", { method: "POST", body: JSON.stringify({ mode: "slow" }) });
    const started = Date.now();
    const err = await hitpay.createPaymentRequest(input, { timeoutMs: 300 }).catch((e) => e);
    expect(err).toBeInstanceOf(hitpay.PaymentStartError);
    expect(err.message).toMatch(/time/i);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("getPaymentRequest", () => {
  test("maps amount to cents and returns status and reference", async () => {
    const created = await hitpay.createPaymentRequest(input);
    const got = await hitpay.getPaymentRequest(created.id);
    expect(got).toEqual({ id: created.id, status: "pending", amountCents: 59950, referenceNumber: "CF-10001" });
  });

  test("an unknown id is a PaymentStartError", async () => {
    await expect(hitpay.getPaymentRequest("nope")).rejects.toBeInstanceOf(hitpay.PaymentStartError);
  });
});

describe("cancelPaymentRequest", () => {
  test("any 2xx answer closes the request, whatever its body; anything else is a PaymentStartError", async () => {
    const answers: [number, string][] = [
      [204, ""],
      [200, ""],
      [200, "ok"],
      [200, '{"id":"x","deleted":true}'],
      [500, ""],
    ];
    let next = 0;
    const seen: { method?: string; key?: string | string[] }[] = [];
    const server = http.createServer((req, res) => {
      seen.push({ method: req.method, key: req.headers["x-business-api-key"] });
      const [status, body] = answers[next++]!;
      res.writeHead(status, body ? { "content-type": "text/plain" } : {}).end(body);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (let i = 0; i < 4; i++) await expect(hitpay.cancelPaymentRequest("req_1", { baseUrl })).resolves.toBeUndefined();
      const err = await hitpay.cancelPaymentRequest("req_1", { baseUrl }).catch((e) => e);
      expect(err).toBeInstanceOf(hitpay.PaymentStartError);
      expect(err.message).toMatch(/500/);
      expect(seen.every((x) => x.method === "DELETE" && x.key === API_KEY)).toBe(true);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("fake HitPay checkout page", () => {
  async function pay(button: "pay" | "fail" | "cancel") {
    const created = await hitpay.createPaymentRequest(input);
    const page = await fetch(created.url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/Pay/);
    expect(html).toMatch(/Fail/);
    expect(html).toMatch(/Cancel/);
    const r = await fetch(`${fakeServer.url}/checkout/${created.id}/${button}`, { method: "POST", redirect: "manual" });
    return { created, r };
  }

  test("Pay posts a correctly signed completed event, then redirects back", async () => {
    const { created, r } = await pay("pay");
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("location")!);
    expect(loc.searchParams.get("reference")).toBe(created.id);
    expect(loc.searchParams.get("status")).toBe("completed");
    expect(loc.pathname).toBe("/checkout/return");

    expect(received).toHaveLength(1);
    const { headers, raw } = only();
    expect(headers["hitpay-event-type"]).toBe("completed");
    expect(headers["hitpay-event-object"]).toBe("payment_request");
    expect(headers["user-agent"]).toBe("HitPay v2.0");
    expect(verifySignature(raw, headers["hitpay-signature"] as string, SALT)).toBe(true);
    expect(verifySignature(raw, headers["hitpay-signature"] as string, "wrong-salt")).toBe(false);
    const body = JSON.parse(raw.toString("utf8"));
    expect(body).toMatchObject({
      id: created.id,
      email: "buyer@example.test",
      amount: "599.50",
      currency: "SGD",
      status: "completed",
      reference_number: "CF-10001",
    });
    expect(body.payments).toHaveLength(1);
    expect(body.payments[0]).toMatchObject({ status: "succeeded", amount: "599.50", currency: "SGD" });
    expect(body.payments[0].id).toBeTruthy();

    // and the fake now reports it as completed
    expect((await hitpay.getPaymentRequest(created.id)).status).toBe("completed");
  });

  test("Fail and Cancel post signed events with their own statuses", async () => {
    for (const [button, status] of [
      ["fail", "failed"],
      ["cancel", "canceled"],
    ] as const) {
      received = [];
      const { r } = await pay(button);
      expect(new URL(r.headers.get("location")!).searchParams.get("status")).toBe(status);
      expect(received).toHaveLength(1);
      expect(verifySignature(only().raw, only().headers["hitpay-signature"] as string, SALT)).toBe(true);
      expect(JSON.parse(only().raw.toString("utf8")).status).toBe(status);
    }
  });
});
