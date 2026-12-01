import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { signBody, verifySignature } from "@/modules/payments/signature";

const salt = "test-salt-not-real";
const raw = Buffer.from('{"id":"abc","amount":"599.00","note":"café"}', "utf8");
const good = createHmac("sha256", salt).update(raw).digest("hex");

describe("signBody", () => {
  test("is hex HMAC-SHA256 of the raw bytes", () => {
    expect(signBody(raw, salt)).toBe(good);
    expect(signBody(raw.toString("utf8"), salt)).toBe(good);
  });
});

describe("verifySignature", () => {
  test("accepts a good signature", () => expect(verifySignature(raw, good, salt)).toBe(true));
  test("accepts uppercase hex", () => expect(verifySignature(raw, good.toUpperCase(), salt)).toBe(true));
  test("rejects a changed body", () => expect(verifySignature(Buffer.from(raw.toString() + " "), good, salt)).toBe(false));
  test("rejects a wrong salt", () => expect(verifySignature(raw, good, "other")).toBe(false));
  test("rejects a wrong signature of the right length", () => expect(verifySignature(raw, "0".repeat(64), salt)).toBe(false));
  test("rejects a wrong length without throwing", () => {
    expect(verifySignature(raw, good.slice(0, 62), salt)).toBe(false);
    expect(verifySignature(raw, good + "00", salt)).toBe(false);
  });
  test("rejects non-hex of the right length", () => expect(verifySignature(raw, "z".repeat(64), salt)).toBe(false));
  test("rejects a missing or empty header", () => {
    expect(verifySignature(raw, null, salt)).toBe(false);
    expect(verifySignature(raw, "", salt)).toBe(false);
  });
  test("rejects an empty salt", () => expect(verifySignature(raw, signBody(raw, ""), "")).toBe(false));
});
