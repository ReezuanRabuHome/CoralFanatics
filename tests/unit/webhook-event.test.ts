import { describe, expect, test } from "vitest";
import { dedupeKey, invalidKey, readHitPayEvent, STORED_PAYLOAD_MAX_BYTES, storedPayload } from "@/modules/payments/webhook-event";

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
    });
  });

  test("a failed event has no payments", () => {
    expect(readHitPayEvent({ ...body, status: "failed", payments: [] })).toMatchObject({ status: "failed", paymentId: null, paymentType: null });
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
    expect(readHitPayEvent({ ...body, reference_number: 42, amount: 210, currency: null, payments: [{ id: 7 }] })).toMatchObject({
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
    // PostgreSQL's jsonb can't hold a NUL character, so such a body is kept as its size too.
    expect(storedPayload(Buffer.from('{"a":"\\u0000"}'))).toEqual({ unparsed: true, bytes: 14 });
  });
});
