import "server-only";
import { env } from "@/env";
import { fromHitPayAmount, toHitPayAmount } from "./money";

/** HitPay could not start or read a payment. The message is safe to log: it never holds the API key or the response body. */
export class PaymentStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentStartError";
  }
}

export type PaymentRequestInput = {
  amountCents: number;
  email: string;
  name: string;
  orderNumber: string;
  redirectUrl: string;
  expiresAt: Date;
};

/** Test-only knobs. Production callers pass nothing. */
export type RequestOptions = { timeoutMs?: number; baseUrl?: string; apiKey?: string | undefined };

const TIMEOUT_MS = 10_000;

/** HitPay wants Singapore time (UTC+8, no daylight saving) as `YYYY-MM-DD HH:mm:ss`. */
export function formatSgtExpiry(d: Date): string {
  if (Number.isNaN(d.getTime())) throw new Error("Invalid expiry date");
  return new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
}

async function call(method: "GET" | "POST" | "DELETE", path: string, body: URLSearchParams | undefined, opts: RequestOptions): Promise<unknown> {
  const key = "apiKey" in opts ? opts.apiKey : env.HITPAY_API_KEY;
  if (!key) throw new PaymentStartError("HitPay is not configured (HITPAY_API_KEY is missing)");
  const base = (opts.baseUrl ?? env.HITPAY_API_BASE).replace(/\/+$/, "");
  const headers: Record<string, string> = { "X-BUSINESS-API-KEY": key, "X-Requested-With": "XMLHttpRequest", Accept: "application/json" };
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  let res: Response;
  try {
    res = await fetch(base + path, { method, headers, body: body?.toString(), signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new PaymentStartError(timedOut ? "HitPay did not answer in time" : "HitPay could not be reached");
  }
  if (!res.ok) throw new PaymentStartError(`HitPay answered with status ${res.status}`);
  // A DELETE has done its work on any 2xx, whatever the body (HitPay may answer 204, or 200 with no JSON).
  if (method === "DELETE") {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  try {
    return await res.json();
  } catch {
    throw new PaymentStartError("HitPay sent a reply we could not read");
  }
}

const asString = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export async function createPaymentRequest(input: PaymentRequestInput, opts: RequestOptions = {}): Promise<{ id: string; url: string; status: string }> {
  const form = new URLSearchParams({
    amount: toHitPayAmount(input.amountCents),
    currency: "SGD",
    email: input.email,
    name: input.name,
    reference_number: input.orderNumber,
    redirect_url: input.redirectUrl,
    expiry_date: formatSgtExpiry(input.expiresAt),
    purpose: `Coral Fanatics order ${input.orderNumber}`,
  });
  const json = (await call("POST", "/v1/payment-requests", form, opts)) as Record<string, unknown> | null;
  const id = asString(json?.id);
  const url = asString(json?.url);
  const status = asString(json?.status);
  if (!id || !url || !status) throw new PaymentStartError("HitPay sent a reply we could not use");
  return { id, url, status };
}

export async function getPaymentRequest(
  id: string,
  opts: RequestOptions = {},
): Promise<{ id: string; status: string; amountCents: number; referenceNumber: string | null }> {
  const json = (await call("GET", `/v1/payment-requests/${encodeURIComponent(id)}`, undefined, opts)) as Record<string, unknown> | null;
  const rid = asString(json?.id);
  const status = asString(json?.status);
  let amountCents: number;
  try {
    amountCents = fromHitPayAmount(String(json?.amount));
  } catch {
    throw new PaymentStartError("HitPay sent an amount we could not read");
  }
  if (!rid || !status) throw new PaymentStartError("HitPay sent a reply we could not use");
  return { id: rid, status, amountCents, referenceNumber: asString(json?.reference_number) };
}

/**
 * Closes a payment request at HitPay (`DELETE /v1/payment-requests/{id}`), so its page can no longer take money.
 * Used when the shopper cancels or tries again with a new request. A short timeout by default: the caller treats a
 * failure as "logged, carry on".
 */
export async function cancelPaymentRequest(id: string, opts: RequestOptions = {}): Promise<void> {
  await call("DELETE", `/v1/payment-requests/${encodeURIComponent(id)}`, undefined, { timeoutMs: 3_000, ...opts });
}
