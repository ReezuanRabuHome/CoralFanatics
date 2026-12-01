import { clientIp, limiterKey, limitRequest } from "@/modules/auth/rate-limit";
import { ORDER_COOKIE, orderFromAccessCookie } from "@/modules/checkout/service";
import { resolveBag } from "@/modules/storefront/bag";
import { MAX_BAG_LINES, parseBagLines } from "@/modules/storefront/bag-lines";

/**
 * POST /api/bag/resolve: the shop's bag drawer sends what is in the bag (coral codes, size ids and
 * quantities) and gets back titles, current prices, stock limits and photos. Public, like the shop, so it
 * is limited per visitor (60 a minute) and never cached. Prices are never taken from the request. A shopper whose
 * own order is on hold (their cf_order cookie) still sees its corals and stock in the bag.
 */
const MAX_BODY = 20_000;
const HEADERS = { "cache-control": "no-store" };
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...HEADERS, ...extra } });

/** The body as text, or null as soon as it holds more than `max` bytes. */
async function readText(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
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
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(req: Request) {
  const limit = await limitRequest(`bag:${limiterKey(clientIp(req.headers))}`, 60, 60_000);
  if (!limit.ok) return json({ error: "Too many requests. Try again shortly." }, 429, { "retry-after": String(limit.retryAfterSeconds) });

  // 50 lines are about 5 KB. The body is read as it arrives and dropped once it passes the limit, whether or
  // not the request says how long it is (a chunked request doesn't), so a huge body is never held in memory.
  const text = await readText(req, MAX_BODY);
  if (text === null) return json({ error: "That request is too large." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "Send the bag as JSON." }, 400);
  }
  const lines = body && typeof body === "object" && !Array.isArray(body) ? (body as { lines?: unknown }).lines : undefined;
  if (!Array.isArray(lines)) return json({ error: "Send the bag as { lines: [...] }." }, 400);
  if (lines.length > MAX_BAG_LINES) return json({ error: `A bag holds at most ${MAX_BAG_LINES} lines.` }, 400);

  // The shopper's own order on hold, only through its cookie: its corals and stock still count as theirs.
  const held = await orderFromAccessCookie(cookieValue(req.headers, ORDER_COOKIE));
  return json(await resolveBag(parseBagLines(lines), { heldOrderId: held?.id ?? null }));
}

function cookieValue(headers: Headers, name: string): string | undefined {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0 || part.slice(0, i).trim() !== name) continue;
    // The order cookie never needs decoding; a malformed escape from elsewhere is just not our cookie.
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}
