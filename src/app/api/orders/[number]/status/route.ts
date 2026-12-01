import { NextResponse, type NextRequest } from "next/server";
import { clientIp, limiterKey, limitRequest } from "@/modules/auth/rate-limit";
import { orderStatus } from "@/modules/checkout/order-access";
import { ORDER_COOKIE } from "@/modules/checkout/service";

/**
 * GET /api/orders/<number>/status: what the return page polls while HitPay's webhook is on its way.
 *
 * Public (no account), but it answers only the browser holding the order's `cf_order` cookie: the number in the
 * address must be the cookie's, and the cookie's token must hash to the order's `accessTokenHash` (constant-time).
 * Anything else is a bare 404, the same whether or not the order exists. The answer is the status words and
 * when the hold ends, nothing else, never cached. Limited to 60 requests a minute per visitor (the page polls
 * every 2 seconds, then every 5).
 *
 * `?check=1` (sent once the page has waited a minute) lets an order still waiting ask HitPay; it never marks
 * anything paid.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(req: NextRequest, { params }: { params: Promise<{ number: string }> }) {
  if (!(await limitRequest(`order-status:${limiterKey(clientIp(req.headers))}`, 60, 60_000)).ok) return new Response(null, { status: 429, headers: NO_STORE });
  const { number } = await params;
  const r = await orderStatus(req.cookies.get(ORDER_COOKIE)?.value, number, { check: req.nextUrl.searchParams.get("check") === "1" });
  if (!r) return new Response(null, { status: 404, headers: NO_STORE });
  return NextResponse.json({ status: r.status, holdEndsAt: r.holdEndsAt }, { headers: NO_STORE });
}
