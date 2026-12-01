import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** Server-side checks can't be left to the menu: every admin page and every server action guards itself. */

const walk = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)])) : [];

describe("guards", () => {
  test("every signed-in admin page calls requirePermission", () => {
    const pages = walk("src/app/admin/(app)").filter((f) => f.endsWith("page.tsx"));
    expect(pages.length).toBeGreaterThan(4);
    for (const page of pages) expect(readFileSync(page, "utf8"), page).toMatch(/await requirePermission\(/);
  });

  test("signed-in admin pages are server components (a client page can't check permissions)", () => {
    for (const page of walk("src/app/admin/(app)").filter((f) => f.endsWith("page.tsx"))) {
      expect(readFileSync(page, "utf8").trimStart().startsWith('"use client"'), page).toBe(false);
    }
  });

  /**
   * Routes anyone may call. Each has the reason it is safe, and the code that makes it safe must be in the
   * file. Every other route needs a signed-in admin. The bag resolver and the HitPay webhook join this list.
   */
  const PUBLIC_ROUTES: Record<string, { reason: string; mustUse: RegExp[]; alsoCheck?: Record<string, RegExp[]> }> = {
    // Shop photos: serves a photo only while its coral or product passes the shop's own visibility rule.
    "src/app/media/[...key]/route.ts": {
      reason: "Shop photos of corals and products shoppers can see; drafts and hidden items are 404.",
      mustUse: [/from "@\/modules\/storefront\/visibility"/, /specimen: visibleSpecimenWhere/, /product: visibleProductWhere/, /isSafeKey\(key\)/],
    },
    // The shop's bag drawer: reads the same visibility rules as the shop pages, takes no price from the request, and is rate limited per visitor.
    "src/app/api/bag/resolve/route.ts": {
      reason: "The public bag drawer: lines in, server-read titles, prices and stock out; limited to 60 requests a minute per visitor.",
      mustUse: [
        /await limitRequest\(`bag:\$\{clientIp\(req\.headers\)\}`, 60, 60_000\)/,
        /resolveBag\(parseBagLines\(lines\), \{ heldOrderId: held\?\.id \?\? null \}\)/,
        /const held = await orderFromAccessCookie\(cookieValue\(req\.headers, ORDER_COOKIE\)\)/,
        /MAX_BAG_LINES/,
        /"cache-control": "no-store"/,
      ],
      // The visibility rules live in the helper the route calls.
      // A coral reserved for the shopper's own order (and the stock it holds) counts as theirs only through the order cookie.
      alsoCheck: {
        "src/modules/storefront/bag.ts": [
          /visibleSpecimenWhere/,
          /visibleProductWhere/,
          /status: "AVAILABLE"/,
          /status: "RESERVED" as const, reservedOrderId: opts\.heldOrderId/,
          /const left = v\.stock \+ \(heldForMe\.get\(v\.id\) \?\? 0\);\n\s+if \(qty === undefined \|\| left <= 0\) continue;/,
        ],
      },
    },
    // HitPay's payment webhook. HitPay has no session: it is authenticated by the HMAC signature over the raw body, keyed with
    // HITPAY_WEBHOOK_SALT. The bytes are read with a size cap, and the signature is checked before any JSON parsing or database
    // work for the event. No salt configured means every call is refused. Not rate limited (HitPay retries), by design.
    "src/app/api/webhooks/hitpay/route.ts": {
      reason: "HitPay's payment webhook: authenticated by an HMAC-SHA256 signature over the raw body bytes, not a session; bodies over 64 KB are refused.",
      mustUse: [/const raw = await readBytes\(req, WEBHOOK_MAX_BYTES\)/, /status: 413/, /handleHitPayWebhook\(raw, req\.headers\)/],
      alsoCheck: {
        "src/modules/payments/webhook.ts": [
          /if \(!salt\) \{/,
          /webhook salt not configured/,
          /if \(!verifySignature\(raw, headers\.get\("hitpay-signature"\), salt\)\)/,
          /return \{ status: 401 \}/,
        ],
      },
    },
    // The return page's status poll. No account: it answers only the browser holding the order's cf_order cookie (the number must
    // be the cookie's and the token's SHA-256 must equal the stored hash, compared in constant time); anything else is a bare 404.
    // It returns only the status words and when the hold ends, never cached, and is limited per visitor.
    "src/app/api/orders/[number]/status/route.ts": {
      reason: "The return page's order status poll: only with the order's own cookie (else 404), status words and hold end only, 60 a minute per visitor.",
      mustUse: [
        /await limitRequest\(`order-status:\$\{clientIp\(req\.headers\)\}`, 60, 60_000\)/,
        /orderStatus\(req\.cookies\.get\(ORDER_COOKIE\)\?\.value, number,/,
        /if \(!r\) return new Response\(null, \{ status: 404, headers: NO_STORE \}\)/,
        /NextResponse\.json\(\{ status: r\.status, holdEndsAt: r\.holdEndsAt \}/,
        /"cache-control": "no-store"/,
      ],
      alsoCheck: {
        "src/modules/checkout/order-access.ts": [/const access = await orderFromAccessCookie\(cookie, number\);\n\s+if \(!access\) return null;/],
        "src/modules/checkout/service.ts": [/timingSafeEqual/, /!sameHash\(sha256\(c\.token\), o\.accessTokenHash\)/, /number !== c\.number/],
      },
    },
    // The uptime monitor's and Docker's health check (Phase 7 prep). No account: it answers only whether the database is up
    // and how many emails are waiting, never an error, address or version, never cached, and is limited per visitor.
    "src/app/api/health/route.ts": {
      reason: "The health check: database up or down and the email backlog count only, no details on failure, 60 a minute per visitor.",
      mustUse: [/return healthResponse\(req\)/, /export const dynamic = "force-dynamic"/],
      alsoCheck: {
        "src/modules/system/health.ts": [
          /await withTimeout\(limit\(`health:\$\{ip\}`, 60, 60_000\), timeoutMs\)/,
          /const ip = clientIp\(req\.headers\)/,
          /const \{ db = prisma, limit = limitRequest, timeoutMs = HEALTH_TIMEOUT_MS \} = deps/,
          /if \(!allowed\) return new Response\(null, \{ status: 429, headers: NO_STORE \}\)/,
          /const down = \(\) => Response\.json\(\{ db: "down" \}, \{ status: 503, headers: NO_STORE \}\)/,
          /return Response\.json\(\{ db: "ok", outbox \}, \{ headers: NO_STORE \}\)/,
          /const NO_STORE = \{ "cache-control": "no-store" \}/,
        ],
      },
    },
  };

  test("every route outside Better Auth's own uses apiActor (signed in and two-factor set up), or is on the public list", () => {
    const routes = walk("src/app").filter((f) => f.endsWith("route.ts") && !f.startsWith(join("src/app/api/auth")));
    expect(routes.length).toBeGreaterThan(5);
    for (const r of routes) {
      const src = readFileSync(r, "utf8");
      const open = PUBLIC_ROUTES[r];
      if (open) {
        expect(open.reason.length, r).toBeGreaterThan(20);
        for (const use of open.mustUse) expect(src, `${r} must use ${use}`).toMatch(use);
        for (const [file, uses] of Object.entries(open.alsoCheck ?? {}))
          for (const use of uses) expect(readFileSync(file, "utf8"), `${file} (used by ${r}) must use ${use}`).toMatch(use);
        continue;
      }
      expect(src, `${r} has no apiActor check and isn't on the public list`).toMatch(/await apiActor\(/);
      expect(src, r).not.toMatch(/getActor\(/);
    }
    // No stale entries: every public route listed exists.
    for (const r of Object.keys(PUBLIC_ROUTES)) expect(routes, r).toContain(r);
  });

  /**
   * Public pages that read the database outside a route.ts, so the walk above never sees them. Each must apply the
   * shop's visibility rules (src/modules/storefront/visibility.ts) and its own limits.
   */
  const PUBLIC_READERS: Record<string, { reason: string; mustUse: RegExp[] }> = {
    "src/app/sitemap.ts": {
      reason: "The public sitemap: only corals on sale and published products, never drafts, archived items or hidden categories.",
      mustUse: [
        /from "@\/modules\/storefront\/visibility"/,
        /visibleSpecimenWhere, \{ status: "AVAILABLE" \}/,
        /where: visibleProductWhere/,
        /tree\.hidden\(s\.product\.categoryId\)/,
        /tree\.hidden\(p\.categoryId\)/,
        /listCoralTypes\(\)/,
      ],
    },
  };

  /** Shop pages that read one shopper's own order: only through the order cookie (orderFromAccessCookie inside the loaders). */
  const COOKIE_READERS: Record<string, { reason: string; mustUse: RegExp[] }> = {
    "src/app/(store)/checkout/page.tsx": {
      reason: "Checkout shows the shopper's own order still on hold again, found only through its cf_order cookie.",
      mustUse: [/heldOrderView\(\(await cookies\(\)\)\.get\(ORDER_COOKIE\)\?\.value\)/],
    },
    "src/app/(store)/checkout/return/page.tsx": {
      reason: "The return page shows an order only to the browser holding its cf_order cookie; the address is never trusted.",
      mustUse: [/orderPanelView\(\(await cookies\(\)\)\.get\(ORDER_COOKIE\)\?\.value, number\)/, /if \(!r\) return <NotOnThisDevice \/>/],
    },
    "src/app/(store)/checkout/confirmation/page.tsx": {
      reason: "The confirmation shows an order only to the browser holding its cf_order cookie, and only once the webhook marked it paid.",
      mustUse: [/confirmationView\(\(await cookies\(\)\)\.get\(ORDER_COOKIE\)\?\.value/, /if \(!order\) return <NotOnThisDevice \/>/],
    },
  };

  test("shop pages that read a shopper's order do it only through the order cookie", () => {
    const loaders = readFileSync("src/modules/checkout/order-access.ts", "utf8");
    for (const name of ["orderPanelView", "confirmationView", "retryPayment", "cancelOrder"]) {
      const body = loaders.split(`export async function ${name}(`)[1]?.split("\nexport ")[0] ?? "";
      expect(body, `${name} must start from the order cookie`).toMatch(
        /const access = await orderFromAccessCookie\(cookie(, number)?\);\n\s+if \(!access\) return/,
      );
    }
    for (const [file, open] of Object.entries(COOKIE_READERS)) {
      expect(open.reason.length, file).toBeGreaterThan(20);
      expect(existsSync(file), `${file} is listed but missing`).toBe(true);
      for (const use of open.mustUse) expect(readFileSync(file, "utf8"), `${file} must use ${use}`).toMatch(use);
    }
  });

  test("public pages that read the database outside a route (the sitemap) apply the shop's visibility rules", () => {
    for (const [file, open] of Object.entries(PUBLIC_READERS)) {
      expect(open.reason.length, file).toBeGreaterThan(20);
      expect(existsSync(file), `${file} is listed but missing`).toBe(true);
      for (const use of open.mustUse) expect(readFileSync(file, "utf8"), `${file} must use ${use}`).toMatch(use);
    }
  });

  const actionFiles = walk("src/modules").filter((f) => f.endsWith("actions.ts"));

  /**
   * Server actions anyone may call, by `file#name`. Each has the reason it is safe, and what makes it safe must be in
   * its body (or in the helper file it relies on). Every other action calls requireActor first.
   */
  const PUBLIC_ACTIONS: Record<string, { reason: string; mustUse: RegExp[]; alsoCheck?: Record<string, RegExp[]> }> = {
    // Guest checkout: no account exists to check. Limited per visitor; the service prices and checks everything itself.
    "src/modules/checkout/actions.ts#placeOrderAction": {
      reason: "Guest checkout places an order without an account; limited to 10 attempts a minute per visitor, prices and stock read on the server.",
      mustUse: [
        /const ip = clientIp\(await headers\(\)\);/,
        /if \(!\(await limitRequest\(`checkout:\$\{ip\}`, 10, 60_000\)\)\.ok\)\s+return/,
        /placeOrder\(input, \{ ip, origin: env\.BETTER_AUTH_URL \}\)/,
        /httpOnly: true/,
      ],
      alsoCheck: {
        "src/modules/checkout/service.ts": [
          /if \(s && s\.status === "AVAILABLE" && isVisibleSpecimen\(s\) && tree\.coralType\(s\.product\.categoryId\)\)/,
          /visibleProductWhere/,
          /"status" = 'AVAILABLE'/,
          /"onHand" - "reserved" >= \$\{s\.qty\}/,
          /parse\(inputSchema, input\)/,
        ],
      },
    },
    // Order lookup for shoppers without the cookie: number and email must both match; the same words whichever was wrong.
    "src/modules/checkout/actions.ts#lookupOrderAction": {
      reason: "Order lookup by number and email for guests; limited to 10 lookups in 15 minutes per visitor, the same answer for any miss.",
      mustUse: [
        /const ip = clientIp\(await headers\(\)\);/,
        /if \(!\(await limitRequest\(`lookup:\$\{ip\}`, 10, 15 \* 60_000\)\)\.ok\)\s+return/,
        /return lookupOrder\(input\)/,
      ],
      alsoCheck: { "src/modules/checkout/lookup.ts": [/timingSafeEqual\(sha256\(email\)/, /return \{ ok: false, error: NOT_FOUND, code: "NOT_FOUND" \}/] },
    },
    // Try again after a failed payment: only with the order's cookie, only while the hold lasts.
    "src/modules/checkout/actions.ts#retryPaymentAction": {
      reason: "Try again opens a new HitPay request for the shopper's own held order; needs its cf_order cookie, 5 a minute per visitor.",
      mustUse: [
        /const ip = clientIp\(await headers\(\)\);/,
        /if \(!\(await limitRequest\(`retry:\$\{ip\}`, 5, 60_000\)\)\.ok\)\s+return/,
        /retryPayment\(String\(number \?\? ""\), \(await cookies\(\)\)\.get\(ORDER_COOKIE\)\?\.value, \{ ip, origin: env\.BETTER_AUTH_URL \}\)/,
      ],
    },
    // Cancel from the hold panel: only the shopper's own unpaid order, through its cookie.
    "src/modules/checkout/actions.ts#cancelOrderAction": {
      reason: "The shopper cancels their own unpaid order from the hold panel; needs its cf_order cookie, 20 a minute per visitor.",
      mustUse: [
        /const ip = clientIp\(await headers\(\)\);/,
        /if \(!\(await limitRequest\(`cancel:\$\{ip\}`, 20, 60_000\)\)\.ok\)\s+return/,
        /cancelOrder\(String\(number \?\? ""\), \(await cookies\(\)\)\.get\(ORDER_COOKIE\)\?\.value\)/,
      ],
    },
  };

  test("every exported server action calls requireActor first, or is on the public list", () => {
    expect(actionFiles.length).toBeGreaterThan(0);
    const seen: string[] = [];
    for (const file of actionFiles) {
      const src = readFileSync(file, "utf8");
      expect(src.startsWith('"use server"'), file).toBe(true);
      for (const body of src.split(/export async function /).slice(1)) {
        const name = body.slice(0, body.indexOf("("));
        const open = PUBLIC_ACTIONS[`${file}#${name}`];
        if (open) {
          seen.push(`${file}#${name}`);
          expect(open.reason.length, name).toBeGreaterThan(20);
          expect(body, `${file}: ${name} is public and must not pretend otherwise`).not.toContain("requireActor");
          for (const use of open.mustUse) expect(body, `${file}: ${name} must use ${use}`).toMatch(use);
          for (const [helper, uses] of Object.entries(open.alsoCheck ?? {}))
            for (const use of uses) expect(readFileSync(helper, "utf8"), `${helper} (used by ${name}) must use ${use}`).toMatch(use);
          continue;
        }
        expect(body.split("\n").slice(1, 3).join("\n"), `${file}: ${name}`).toContain("await requireActor()");
      }
    }
    // No stale entries: every public action listed exists.
    for (const k of Object.keys(PUBLIC_ACTIONS)) expect(seen, k).toContain(k);
  });

  test("server actions export nothing but async functions", () => {
    for (const file of actionFiles) {
      const exports = readFileSync(file, "utf8").match(/^export .*/gm) ?? [];
      expect(
        exports.every((l) => l.startsWith("export async function ")),
        file,
      ).toBe(true);
    }
  });
});
