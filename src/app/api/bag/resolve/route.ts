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

export async function POST(req: Request) {
  const limit = await limitRequest(`bag:${clientIp(req.headers)}`, 60, 60_000);
  if (!limit.ok) return json({ error: "Too many requests. Try again shortly." }, 429, { "retry-after": String(limit.retryAfterSeconds) });

  // 50 lines are about 5 KB: refuse anything much larger before reading it.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "That request is too large." }, 413);
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return json({ error: "That request is too large." }, 413);
    body = JSON.parse(text);
  } catch {
    return json({ error: "Send the bag as JSON." }, 400);
  }
  const lines = body && typeof body === "object" && !Array.isArray(body) ? (body as { lines?: unknown }).lines : undefined;
  if (!Array.isArray(lines)) return json({ error: "Send the bag as { lines: [...] }." }, 400);
  if (lines.length > MAX_BAG_LINES) return json({ error: `A bag holds at most ${MAX_BAG_LINES} lines.` }, 400);

  return json(await resolveBag(parseBagLines(lines)));
}
