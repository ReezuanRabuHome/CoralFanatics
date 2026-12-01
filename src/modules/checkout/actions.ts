"use server";
import { cookies, headers } from "next/headers";
import { env } from "@/env";
import { clientIp, limitRequest } from "@/modules/auth/rate-limit";
import { ORDER_COOKIE, ORDER_COOKIE_MAX_AGE, orderCookieValue, placeOrder } from "./service";

/**
 * The checkout's one action. Public on purpose: shoppers check out without an account (tests/unit/guards.test.ts
 * lists it in PUBLIC_ACTIONS). It is limited to 10 attempts a minute per visitor, and the service re-checks
 * everything: prices, stock, rules and dates come from the server, never from the page.
 *
 * The access token goes into the HttpOnly cookie only; the page gets the order number, HitPay's URL and when the
 * hold ends. The return URL is built from the app's own configured address, never from a request header.
 */
export async function placeOrderAction(input: unknown) {
  // Public: no signed-in check (see above).
  const ip = clientIp(await headers());
  if (!(await limitRequest(`checkout:${ip}`, 10, 60_000)).ok) return { ok: false as const, error: "Too many attempts. Please wait a minute and try again." };
  const r = await placeOrder(input, { ip, origin: env.BETTER_AUTH_URL });
  if (!r.ok) return r;
  if (r.accessToken)
    (await cookies()).set(ORDER_COOKIE, orderCookieValue(r.number, r.accessToken), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: ORDER_COOKIE_MAX_AGE,
    });
  return { ok: true as const, number: r.number, checkoutUrl: r.checkoutUrl, holdEndsAt: r.holdEndsAt.toISOString() };
}
