import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Hex HMAC-SHA256 over the raw body bytes: the HitPay event-webhook signature. */
export function signBody(raw: string | Buffer, salt: string): string {
  return createHmac("sha256", salt).update(raw).digest("hex");
}

const HEX64 = /^[0-9a-f]{64}$/i;

/** Constant-time check of the `Hitpay-Signature` header against the raw request bytes. Never throws; false on anything unusual. */
export function verifySignature(raw: Buffer, header: string | null | undefined, salt: string): boolean {
  if (!salt || !header || !HEX64.test(header)) return false;
  const expected = Buffer.from(signBody(raw, salt), "hex");
  const given = Buffer.from(header, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
