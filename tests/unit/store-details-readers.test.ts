import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Footer } from "@/components/store/Footer";
import { FulfilmentSummary } from "@/components/store/FactsGrid";
import { DEFAULT_STORE_DETAILS, fulfilmentTexts, withDefaults } from "@/modules/store-details/rules";

/**
 * The shop's phone, email, links, delivery and policy blanks are the Owner's Store details (owner-controls design,
 * Part 2): every reader goes through src/modules/store-details/, never straight to the code defaults in
 * src/config/placeholders.ts, or a saved value would show on one page and not on another.
 */

const walk = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)])) : [];

/** Files that may still read more than the fixed facts, each with its reason. */
const EXCEPTIONS: Record<string, string> = {
  "src/modules/store-details/rules.ts": "The code defaults the stored details fall back to.",
  "src/components/ErrorScreen.tsx": "An error boundary runs in the browser and can't read the database: it keeps the code defaults.",
  "src/app/admin/(app)/orders/[number]/packing-slip/page.tsx": "The shop's name only.",
};
/** The facts that are not Store details: the site address and the GST note. */
const ALLOWED = new Set(["siteUrl", "policies"]);

const PLACEHOLDERS = /["'](?:@\/|(?:\.\.?\/)+)config\/placeholders["']/g;
const NAMED = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'](?:@\/|(?:\.\.?\/)+)config\/placeholders["']/g;

/** Every name a file imports from placeholders; "*" for any other kind of import (default, namespace, require, import()). */
function importedNames(src: string): string[] {
  const named = [...src.matchAll(NAMED)];
  const names = named.flatMap((m) =>
    m[1]!
      .split(",")
      .map((s) =>
        s
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0]!
          .trim(),
      )
      .filter(Boolean),
  );
  const others = [...src.matchAll(PLACEHOLDERS)].length - named.length;
  return others > 0 ? [...names, "*"] : names;
}

describe("Store details readers", () => {
  const files = walk("src").filter((f) => /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f));
  const readers = files.map((f) => ({ f, names: importedNames(readFileSync(f, "utf8")) })).filter((r) => r.names.length > 0);

  test("only the listed files read more than siteUrl and policies from placeholders", () => {
    expect(readers.length).toBeGreaterThan(3);
    for (const { f, names } of readers) {
      if (EXCEPTIONS[f]) continue;
      expect(
        names.filter((n) => !ALLOWED.has(n)),
        `${f} imports Store details from placeholders: read them with getStoreDetails() or storeDetailsIfAvailable()`,
      ).toEqual([]);
    }
    for (const f of Object.keys(EXCEPTIONS)) expect(existsSync(f), f).toBe(true);
  });

  test("only store-details/rules.ts reads the policy drafts", () => {
    for (const { f, names } of readers) if (f !== "src/modules/store-details/rules.ts") expect(names, f).not.toContain("policyDrafts");
  });

  test("the import reader sees every kind of import", () => {
    expect(importedNames(`import { store, type X, fulfilment as f } from "@/config/placeholders";`)).toEqual(["store", "X", "fulfilment"]);
    expect(importedNames(`import type { Y } from "../../config/placeholders";`)).toEqual(["Y"]);
    expect(importedNames(`import * as p from "@/config/placeholders";`)).toEqual(["*"]);
    expect(importedNames(`const p = await import("@/config/placeholders");`)).toEqual(["*"]);
    expect(importedNames(`import { siteUrl } from "@/config/site";`)).toEqual([]);
  });
});

describe("what the shop shows from the Store details", () => {
  const footer = (contact: Parameters<typeof Footer>[0]["contact"]) => renderToStaticMarkup(createElement(Footer, { outlets: [], groups: [], contact }));

  test("the footer shows the phone, and WhatsApp and social links only when saved", () => {
    const plain = footer(DEFAULT_STORE_DETAILS);
    expect(plain).toContain("Phone to be confirmed");
    expect(plain).not.toContain("wa.me");
    expect(plain).not.toContain('target="_blank"');

    const d = withDefaults({
      phone: "+65 6123 4567",
      whatsapp: "+65 9123-4567",
      social: [
        { label: "Instagram", href: "https://instagram.com/coralfanatics" },
        { label: "Facebook", href: "https://facebook.com/coralfanatics" },
      ],
    });
    const html = footer(d);
    expect(html).toContain("+65 6123 4567");
    expect(html).toContain('href="https://wa.me/6591234567"');
    expect(html).toContain(">WhatsApp<");
    for (const s of d.social) expect(html).toMatch(new RegExp(`<a [^>]*href="${s.href}"[^>]*>${s.label}</a>`));
    expect(html.match(/rel="noopener"/g)).toHaveLength(2 + 1);
    expect(html.match(/target="_blank"/g)).toHaveLength(2 + 1);
  });

  test("the fulfilment summary shows the texts it is given", () => {
    const texts = fulfilmentTexts(withDefaults({ deliveryFeeCents: 1800, deliveryDays: "Tuesdays and Fridays" }));
    const live = renderToStaticMarkup(createElement(FulfilmentSummary, { livestock: true, texts }));
    expect(live).toContain("Scheduled livestock delivery: S$18, free from S$200. Delivery days: Tuesdays and Fridays.");
    const dry = renderToStaticMarkup(createElement(FulfilmentSummary, { livestock: false, texts }));
    expect(dry).toContain("Delivered to your door: S$18, free from S$200. Delivery days: Tuesdays and Fridays.");
  });
});
