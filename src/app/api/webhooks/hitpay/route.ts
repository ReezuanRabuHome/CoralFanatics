import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { WEBHOOK_MAX_BYTES } from "@/modules/payments/webhook-event";

/**
 * POST /api/webhooks/hitpay: HitPay's event webhook (registered in HitPay's dashboard in Phase 7).
 *
 * Public: HitPay has no session. It is authenticated by the `Hitpay-Signature` header, an HMAC-SHA256 over the exact
 * body bytes, so the body is read as raw bytes and never re-serialised. Bodies over 64 KB are refused before anything
 * else (a real one is a few KB). Not rate limited, by design: HitPay retries, and the signature is checked before any
 * other work (src/modules/payments/webhook.ts).
 */
const HEADERS = { "cache-control": "no-store" };

/** The body as bytes, or null as soon as it holds more than `max` bytes (a chunked body has no length to trust). */
async function readBytes(req: Request, max: number): Promise<Buffer | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function POST(req: Request) {
  const raw = await readBytes(req, WEBHOOK_MAX_BYTES);
  if (raw === null) return Response.json({ error: "Request body too large." }, { status: 413, headers: HEADERS });
  const { status } = await handleHitPayWebhook(raw, req.headers);
  return Response.json({ ok: status === 200 }, { status, headers: HEADERS });
}
