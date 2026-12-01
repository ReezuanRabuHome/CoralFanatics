import { createHash } from "node:crypto";

/**
 * Reading a HitPay event-webhook body (pure: no database, no secrets). The body is a payment request object:
 * `id`, `status`, `reference_number`, `amount` (a dollar string), `currency` and `payments: [{ id, payment_type, … }]`.
 * See docs/planning/hitpay-integration-notes.md.
 */

/** The largest webhook body read. A real HitPay body is a few KB; anything larger is refused (413) unread. */
export const WEBHOOK_MAX_BYTES = 64 * 1024;
/** The largest body kept as JSON when its signature fails; larger ones are kept as their size only. */
export const STORED_PAYLOAD_MAX_BYTES = 8 * 1024;

export type HitPayEvent = {
  /** The payment request id (our Payment.providerPaymentRequestId). */
  requestId: string;
  status: string;
  /** Our order number, as sent in reference_number. */
  reference: string | null;
  amount: string | null;
  currency: string | null;
  /** The first payment's id, when there is one (completed events). */
  paymentId: string | null;
  paymentType: string | null;
};

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
/** HitPay ids are UUID-like. Anything else (a colon especially, which would make dedupe keys ambiguous) is not trusted. */
const id = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(v) ? v : null);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The fields the webhook uses, or null when the body has no usable request id and status. Odd optional fields read as null. */
export function readHitPayEvent(body: unknown): HitPayEvent | null {
  if (!isObject(body)) return null;
  const requestId = id(body.id);
  const status = text(body.status, 40);
  if (!requestId || !status) return null;
  const first = Array.isArray(body.payments) && isObject(body.payments[0]) ? body.payments[0] : null;
  return {
    requestId,
    status,
    reference: text(body.reference_number, 40),
    amount: text(body.amount, 20),
    currency: text(body.currency, 10),
    paymentId: first ? id(first.id) : null,
    paymentType: first ? text(first.payment_type, 40) : null,
  };
}

/** `<payment request id>:<status>:<first payment id or "-">`: the same event delivered twice has the same key. */
export const dedupeKey = (e: HitPayEvent): string => `${e.requestId}:${e.status}:${e.paymentId ?? "-"}`;

const sha256 = (raw: Buffer) => createHash("sha256").update(raw).digest("hex");

/** The key a body with a bad signature is stored under. It has one colon; a real key always has two, so they never collide. */
export const invalidKey = (raw: Buffer): string => `invalid:${sha256(raw)}`;
/** The key a correctly signed body that isn't a payment request is stored under (one colon, like invalidKey). */
export const unreadableKey = (raw: Buffer): string => `unreadable:${sha256(raw)}`;

/**
 * What is stored for a body: the parsed JSON when it is a small object or array that PostgreSQL's jsonb can hold,
 * otherwise `{ unparsed: true, bytes }`.
 */
export function storedPayload(raw: Buffer, max = STORED_PAYLOAD_MAX_BYTES): object {
  const fallback = { unparsed: true, bytes: raw.length };
  if (raw.length > max) return fallback;
  const s = raw.toString("utf8");
  if (s.includes("\\u0000")) return fallback;
  try {
    const parsed: unknown = JSON.parse(s);
    return typeof parsed === "object" && parsed !== null ? parsed : fallback;
  } catch {
    return fallback;
  }
}
