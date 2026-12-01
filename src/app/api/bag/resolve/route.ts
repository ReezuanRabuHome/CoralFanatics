import { clientIp, limitRequest } from "@/modules/auth/rate-limit";
import { resolveBag } from "@/modules/storefront/bag";
import { MAX_BAG_LINES, parseBagLines } from "@/modules/storefront/bag-lines";

/**
 * POST /api/bag/resolve: the shop's bag drawer sends what is in the bag (coral codes, size ids and
 * quantities) and gets back titles, current prices, stock limits and photos. Public, like the shop, so it
 * is limited per visitor (60 a minute) and never cached. Prices are never taken from the request.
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
  const limit = await limitRequest(`bag:${clientIp(req.headers)}`, 60, 60_000);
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

  return json(await resolveBag(parseBagLines(lines)));
}
