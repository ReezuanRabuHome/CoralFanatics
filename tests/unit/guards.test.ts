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
        /resolveBag\(parseBagLines\(/,
        /MAX_BAG_LINES/,
        /"cache-control": "no-store"/,
      ],
      // The visibility rules live in the helper the route calls.
      alsoCheck: { "src/modules/storefront/bag.ts": [/visibleSpecimenWhere/, /visibleProductWhere/, /status: "AVAILABLE"/, /v\.stock <= 0/] },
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

  test("public pages that read the database outside a route (the sitemap) apply the shop's visibility rules", () => {
    for (const [file, open] of Object.entries(PUBLIC_READERS)) {
      expect(open.reason.length, file).toBeGreaterThan(20);
      expect(existsSync(file), `${file} is listed but missing`).toBe(true);
      for (const use of open.mustUse) expect(readFileSync(file, "utf8"), `${file} must use ${use}`).toMatch(use);
    }
  });

  const actionFiles = walk("src/modules").filter((f) => f.endsWith("actions.ts"));

  test("every exported server action calls requireActor first", () => {
    expect(actionFiles.length).toBeGreaterThan(0);
    for (const file of actionFiles) {
      const src = readFileSync(file, "utf8");
      expect(src.startsWith('"use server"'), file).toBe(true);
      for (const body of src.split(/export async function /).slice(1)) {
        const name = body.slice(0, body.indexOf("("));
        expect(body.split("\n").slice(1, 3).join("\n"), `${file}: ${name}`).toContain("await requireActor()");
      }
    }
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
