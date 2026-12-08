"use server";
import { cookies, headers } from "next/headers";
import { env } from "@/env";
import { clientIp, limiterKey, limitRequest } from "@/modules/auth/rate-limit";
import { lookupOrder } from "./lookup";
import { previewMemberCode } from "./member-code";
import { orderCookieSecure } from "./rules";
import { cancelOrder, retryPayment } from "./order-access";
import { ORDER_COOKIE, ORDER_COOKIE_MAX_AGE, orderCookieValue, orderFromAccessCookie, placeOrder, reissueAccessToken } from "./service";

/**
 * The checkout's actions. All public on purpose: shoppers check out without an account (tests/unit/guards.test.ts
 * lists them in PUBLIC_ACTIONS). Each is limited per visitor, and the services re-check everything: prices, stock,
 * rules and dates come from the server, never from the page, and an order is only ever reached through its cookie
 * (or, for lookup, its number and email).
 *
 * The access token goes into the HttpOnly cookie only; the page gets the order number, HitPay's URL, the total and
 * when the hold ends. Return URLs are built from the app's own configured address, never from a request header.
 */
export async function placeOrderAction(input: unknown) {
  // Public: no signed-in check (see above).
  const ip = clientIp(await headers());
  if (!(await limitRequest(`checkout:${limiterKey(ip)}`, 10, 60_000)).ok)
    return { ok: false as const, error: "Too many attempts. Please wait a minute and try again.", code: "TOO_MANY" as const };
  // Pay with a member code checks the code too: it draws from Apply's bucket, so codes can't be guessed through Pay.
  if (sendsMemberCode(input) && !(await limitRequest(`member-code:${limiterKey(ip)}`, 10, 15 * 60_000)).ok)
    return { ok: false as const, error: MEMBER_CODE_TOO_MANY, code: "TOO_MANY" as const };
  const r = await placeOrder(input, { ip, origin: env.BETTER_AUTH_URL });
  if (!r.ok) return r;
  const jar = await cookies();
  // A repeat of the same attempt (its first answer was lost) from a browser without a working cookie for the
  // order gets a fresh token, so the hold panel, return page and confirmation still work there.
  const token = r.accessToken ?? ((await orderFromAccessCookie(jar.get(ORDER_COOKIE)?.value, r.number)) ? null : await reissueAccessToken(r.number));
  if (token)
    jar.set(ORDER_COOKIE, orderCookieValue(r.number, token), {
      httpOnly: true,
      sameSite: "lax",
      // Secure behind https and on any production host; not for a production build on http://localhost (CI), where
      // Safari's engine would drop it.
      secure: orderCookieSecure(env.BETTER_AUTH_URL, process.env.NODE_ENV),
      path: "/",
      maxAge: ORDER_COOKIE_MAX_AGE,
    });
  return {
    ok: true as const,
    number: r.number,
    checkoutUrl: r.checkoutUrl,
    holdEndsAt: r.holdEndsAt.toISOString(),
    totalCents: r.totalCents,
    now: new Date().toISOString(),
  };
}

const MEMBER_CODE_TOO_MANY = "Too many attempts. Please wait 15 minutes and try again.";

/** Whether a checkout request carries a member code (anything but blank). */
const sendsMemberCode = (input: unknown): boolean => {
  const code = (input as { memberCode?: unknown } | null)?.memberCode;
  return typeof code === "string" && code.trim() !== "";
};

/**
 * Apply on the checkout's Member code field: what the code would take off this bag (a preview; Pay checks it again).
 * 10 checks in 15 minutes per visitor, the order lookup's limits, in a bucket Pay with a code also draws from.
 */
export async function checkMemberCodeAction(input: unknown) {
  // Public: no signed-in check (see above).
  const ip = clientIp(await headers());
  if (!(await limitRequest(`member-code:${limiterKey(ip)}`, 10, 15 * 60_000)).ok)
    return { ok: false as const, error: MEMBER_CODE_TOO_MANY, code: "TOO_MANY" as const };
  return previewMemberCode(input);
}

/** Order lookup by number and email: 10 lookups in 15 minutes per visitor; the same answer whichever field was wrong. */
export async function lookupOrderAction(input: unknown) {
  // Public: no signed-in check (see above).
  const ip = clientIp(await headers());
  if (!(await limitRequest(`lookup:${limiterKey(ip)}`, 10, 15 * 60_000)).ok)
    return { ok: false as const, error: "Too many attempts. Please wait 15 minutes and try again.", code: "TOO_MANY" as const };
  return lookupOrder(input);
}

/** Try again after a failed payment: a new HitPay request for the same order while it is held. Needs the order cookie. */
export async function retryPaymentAction(number: unknown) {
  // Public: no signed-in check (see above).
  const ip = clientIp(await headers());
  if (!(await limitRequest(`retry:${limiterKey(ip)}`, 5, 60_000)).ok)
    return { ok: false as const, error: "Too many attempts. Please wait a minute and try again.", code: "TOO_MANY" as const };
  const r = await retryPayment(String(number ?? ""), (await cookies()).get(ORDER_COOKIE)?.value, { ip, origin: env.BETTER_AUTH_URL });
  if (!r.ok) return r;
  return { ok: true as const, checkoutUrl: r.checkoutUrl, holdEndsAt: r.holdEndsAt.toISOString(), now: new Date().toISOString() };
}

/** The shopper cancels their own unpaid order from the hold panel, so its items are back on sale at once. Needs the order cookie. */
export async function cancelOrderAction(number: unknown) {
  // Public: no signed-in check (see above).
  const ip = clientIp(await headers());
  if (!(await limitRequest(`cancel:${limiterKey(ip)}`, 20, 60_000)).ok)
    return { ok: false as const, error: "Too many attempts. Please wait a minute and try again.", code: "TOO_MANY" as const };
  return cancelOrder(String(number ?? ""), (await cookies()).get(ORDER_COOKIE)?.value);
}
