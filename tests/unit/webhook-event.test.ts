import { describe, expect, test } from "vitest";
import { dedupeKey, invalidKey, junkPayload, readHitPayEvent, STORED_PAYLOAD_MAX_BYTES, storedPayload } from "@/modules/payments/webhook-event";
import { fromHitPayAmount } from "@/modules/payments/money";

const body = {
  id: "9a1b2c3d-req",
  email: "shopper@example.com",
  amount: "210.00",
  currency: "SGD",
  status: "completed",
  reference_number: "CF-10001",
  payments: [{ id: "pay_abc", status: "succeeded", amount: "210.00", currency: "SGD", payment_type: "paynow_online" }],
};

describe("readHitPayEvent", () => {
  test("reads the fields the webhook uses, and nothing personal", () => {
    expect(readHitPayEvent(body)).toEqual({
      requestId: "9a1b2c3d-req",
      status: "completed",
      reference: "CF-10001",
      amount: "210.00",
      currency: "SGD",
      paymentId: "pay_abc",
      paymentType: "paynow_online",
      paymentAmount: "210.00",
      paymentCurrency: "SGD",
    });
  });

  test("the succeeded payment is the one read, wherever HitPay lists it", () => {
    const failedFirst = {
      ...body,
      payments: [
        { id: "pay_declined", status: "failed", amount: "210.00", currency: "SGD", payment_type: "card" },
        { id: "pay_abc", status: "succeeded", amount: "210.00", currency: "SGD", payment_type: "paynow_online" },
      ],
    };
    expect(readHitPayEvent(failedFirst)).toMatchObject({ paymentId: "pay_abc", paymentType: "paynow_online", paymentAmount: "210.00" });
    // The same event listed in another order has the same key, so a repeat is still a repeat.
    const reordered = { ...failedFirst, payments: [...failedFirst.payments].reverse() };
    expect(dedupeKey(readHitPayEvent(reordered)!)).toBe(dedupeKey(readHitPayEvent(failedFirst)!));
    // With no succeeded payment listed, the first one is read, as before.
    expect(readHitPayEvent({ ...body, payments: [{ id: "pay_x", status: "pending", amount: "210.00" }] })).toMatchObject({ paymentId: "pay_x" });
  });

  test("a failed event has no payments", () => {
    expect(readHitPayEvent({ ...body, status: "failed", payments: [] })).toMatchObject({
      status: "failed",
      paymentId: null,
      paymentType: null,
      paymentAmount: null,
      paymentCurrency: null,
    });
    expect(readHitPayEvent({ ...body, payments: undefined })).toMatchObject({ paymentId: null });
  });

  test("anything without a request id and a status can't be read", () => {
    for (const bad of [
      null,
      [],
      "x",
      1,
      {},
      { ...body, id: "" },
      { ...body, id: 5 },
      { ...body, status: undefined },
      { ...body, id: "x".repeat(101) },
      { ...body, id: "a:b" },
    ])
      expect(readHitPayEvent(bad)).toBeNull();
  });

  test("odd optional fields are dropped, not trusted", () => {
    expect(readHitPayEvent({ ...body, reference_number: 42, amount: ["210"], currency: null, payments: [{ id: 7 }] })).toMatchObject({
      reference: null,
      amount: null,
      currency: null,
      paymentId: null,
    });
  });
});

describe("dedupeKey", () => {
  test("is <payment request id>:<status>:<first payment id or ->", () => {
    expect(dedupeKey(readHitPayEvent(body)!)).toBe("9a1b2c3d-req:completed:pay_abc");
    expect(dedupeKey(readHitPayEvent({ ...body, status: "failed", payments: [] })!)).toBe("9a1b2c3d-req:failed:-");
  });

  test("a bad signature's key can't collide with a real one", () => {
    const k = invalidKey(Buffer.from("junk"));
    expect(k).toMatch(/^invalid:[0-9a-f]{64}$/);
    expect(k).toBe(invalidKey(Buffer.from("junk")));
    expect(k).not.toBe(invalidKey(Buffer.from("junk2")));
  });
});

describe("storedPayload", () => {
  test("keeps a small JSON object, and only a size note for anything else", () => {
    expect(storedPayload(Buffer.from(JSON.stringify(body)))).toEqual(body);
    expect(storedPayload(Buffer.from("not json"))).toEqual({ unparsed: true, bytes: 8 });
    expect(storedPayload(Buffer.from("null"))).toEqual({ unparsed: true, bytes: 4 });
    expect(storedPayload(Buffer.from('"text"'))).toEqual({ unparsed: true, bytes: 6 });
    // Over the stored-payload cap (well under the 64 KB request cap): only its size is kept.
    const big = Buffer.from(JSON.stringify({ pad: "x".repeat(STORED_PAYLOAD_MAX_BYTES) }));
    expect(storedPayload(big)).toEqual({ unparsed: true, bytes: big.length });
    // The text "\u0000" (an escaped backslash, e.g. typed into a name) is ordinary text and is kept.
    expect(storedPayload(Buffer.from(JSON.stringify({ name: "Sam \\u0000 Tan" })))).toEqual({ name: "Sam \\u0000 Tan" });
    // A real NUL character (which PostgreSQL's jsonb can't hold) is stripped from strings and keys, never the whole body.
    expect(storedPayload(Buffer.from(JSON.stringify({ name: "Sam \u0000 Tan", ["k\u0000"]: ["a\u0000", { b: "\u0000c" }] })))).toEqual({
      name: "Sam  Tan",
      k: ["a", { b: "c" }],
    });
  });
});

describe("junkPayload", () => {
  test("keeps the hash, the size and the first 256 bytes as text without control characters, never parsed JSON", () => {
    const raw = Buffer.from(JSON.stringify({ a: "x\n\u0000y", pad: "z".repeat(400) }));
    const j = junkPayload(raw);
    expect(Object.keys(j).sort()).toEqual(["bytes", "head", "sha256"]);
    expect(j.sha256).toBe(invalidKey(raw).slice("invalid:".length));
    expect(j.bytes).toBe(raw.length);
    expect(Buffer.byteLength(j.head)).toBeLessThanOrEqual(256);
    expect(j.head.startsWith('{"a":"x\\n\\u0000y","pad":"zzz')).toBe(true);
    expect(junkPayload(Buffer.from("a\u0000b\nc\td\u007fe\u009bf"))).toMatchObject({ head: "abcdef", bytes: 12 });
  });
});

describe("signed bodies that PostgreSQL can't hold, and amounts sent as numbers", () => {
  test("a lone UTF-16 surrogate is replaced, a real pair is kept", () => {
    const raw = Buffer.from('{"id":"r1","status":"completed","name":"a\\ud800b","pair":"\\ud83d\\ude00","\\udc00":1}', "utf8");
    const stored = storedPayload(raw) as Record<string, unknown>;
    expect(stored.name).toBe("a�b");
    expect(stored.pair).toBe("\u{1F600}");
    expect(Object.keys(stored)).toContain("�");
    expect(JSON.stringify(stored)).not.toMatch(/\\ud800|\\udc00/i);
  });

  test("an amount that arrives as a JSON number is read when it is a plain money amount", () => {
    const body = (amount: unknown, pay: unknown = amount) => ({ id: "r1", status: "completed", amount, payments: [{ id: "p1", amount: pay }] });
    expect(readHitPayEvent(body(599))).toMatchObject({ amount: "599", paymentAmount: "599" });
    expect(readHitPayEvent(body(599.5))).toMatchObject({ amount: "599.5" });
    expect(readHitPayEvent(body(12.34))).toMatchObject({ amount: "12.34" });
    for (const bad of [0.123, 1e21, Number.NaN, Infinity, -5, 1.005]) {
      const e = readHitPayEvent(body(bad))!;
      expect(() => fromHitPayAmount(e.amount!)).toThrow();
      expect(() => fromHitPayAmount(e.paymentAmount!)).toThrow();
    }
  });
});
