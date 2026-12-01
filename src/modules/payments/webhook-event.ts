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
  /** The succeeded payment's id (or the first listed when none says succeeded), when there is one (completed events). */
  paymentId: string | null;
  paymentType: string | null;
  /** What that payment itself took: checked against the order total as well as the request's own amount. */
  paymentAmount: string | null;
  paymentCurrency: string | null;
};

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
/**
 * An amount: normally a dollar string. A JSON number is accepted only when it is a finite plain money amount (at most
 * two decimals, as `fromHitPayAmount` reads it); any other number becomes text that cannot be read, so the amount
 * check treats it as a mismatch and nothing is sold.
 */
const amount = (v: unknown): string | null => {
  if (typeof v !== "number") return text(v, 20);
  const s = String(v);
  return Number.isFinite(v) && /^\d+(\.\d{1,2})?$/.test(s) ? s : "unreadable";
};
/** HitPay ids are UUID-like. Anything else (a colon especially, which would make dedupe keys ambiguous) is not trusted. */
const id = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(v) ? v : null);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The fields the webhook uses, or null when the body has no usable request id and status. Odd optional fields read as null. */
export function readHitPayEvent(body: unknown): HitPayEvent | null {
  if (!isObject(body)) return null;
  const requestId = id(body.id);
  const status = text(body.status, 40);
  if (!requestId || !status) return null;
  // The payment that succeeded (a declined attempt may be listed first); with none marked succeeded, the first listed.
  const listed = Array.isArray(body.payments) ? body.payments.filter(isObject) : [];
  const first = listed.find((p) => p.status === "succeeded") ?? listed[0] ?? null;
  return {
    requestId,
    status,
    reference: text(body.reference_number, 40),
    amount: amount(body.amount),
    currency: text(body.currency, 10),
    paymentId: first ? id(first.id) : null,
    paymentType: first ? text(first.payment_type, 40) : null,
    paymentAmount: first ? amount(first.amount) : null,
    paymentCurrency: first ? text(first.currency, 10) : null,
  };
}

/** `<payment request id>:<status>:<succeeded payment id or "-">`: the same event delivered twice has the same key. */
export const dedupeKey = (e: HitPayEvent): string => `${e.requestId}:${e.status}:${e.paymentId ?? "-"}`;

const sha256 = (raw: Buffer) => createHash("sha256").update(raw).digest("hex");

/** The key a body with a bad signature is stored under. It has one colon; a real key always has two, so they never collide. */
export const invalidKey = (raw: Buffer): string => `invalid:${sha256(raw)}`;
/** The key a correctly signed body that isn't a payment request is stored under (one colon, like invalidKey). */
export const unreadableKey = (raw: Buffer): string => `unreadable:${sha256(raw)}`;

/** A UTF-16 surrogate with no partner: JSON can spell one ("\ud800") but PostgreSQL's jsonb refuses it. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const clean = (s: string) => s.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\uFFFD");

/** Makes every string and key storable as jsonb: U+0000 removed, lone surrogates replaced by U+FFFD; everything else kept. */
function stripNul(v: unknown): unknown {
  if (typeof v === "string") return clean(v);
  if (Array.isArray(v)) return v.map(stripNul);
  if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), stripNul(x)]));
  return v;
}

/**
 * What is stored for a signed body: the parsed JSON when it is an object or array within `max` bytes, with any real
 * NUL character stripped and any lone surrogate replaced in its strings (the text "\\u0000", say an escaped backslash in a name, is ordinary text and
 * is kept). Otherwise `{ unparsed: true, bytes }`. Processing never reads this copy back when it has the verified bytes.
 */
export function storedPayload(raw: Buffer, max = STORED_PAYLOAD_MAX_BYTES): object {
  const fallback = { unparsed: true, bytes: raw.length };
  if (raw.length > max) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    return typeof parsed === "object" && parsed !== null ? (stripNul(parsed) as object) : fallback;
  } catch {
    return fallback;
  }
}

/** How much of a refused body is kept, as text. */
export const JUNK_HEAD_BYTES = 256;

/**
 * What is stored for a body with a bad signature: its hash, its size and its first 256 bytes as text with control
 * characters removed. Never the parsed JSON: an unsigned body is nobody's data to keep.
 */
export function junkPayload(raw: Buffer): { sha256: string; bytes: number; head: string } {
  const head = raw
    .subarray(0, JUNK_HEAD_BYTES)
    .toString("utf8")
    .replace(/\uFFFD+$/, "") // a character cut in half at the end
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "");
  return { sha256: sha256(raw), bytes: raw.length, head };
}
