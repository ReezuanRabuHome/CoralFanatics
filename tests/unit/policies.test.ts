import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  livestockTermsAccepted,
  livestockTermsText,
  parseInline,
  policiesMarkdown,
  policyPagesFor,
  policySlugs,
  type PolicyPage,
} from "@/modules/policies/content";
import { termsVersion } from "@/modules/checkout/rules";
import { DEFAULT_STORE_DETAILS, withDefaults } from "@/modules/store-details/rules";

const policyPages = policyPagesFor(DEFAULT_STORE_DETAILS);
const blockTexts = (page: PolicyPage) => page.blocks.flatMap((b) => ("p" in b ? [b.p] : "ul" in b ? b.ul : "ol" in b ? b.ol : []));
const texts = () => policySlugs.flatMap((s) => blockTexts(policyPages[s]));

describe("draft policies", () => {
  test("docs/policies-draft.md is what npm run policies:md writes (the owner's copy matches the pages)", () => {
    expect(readFileSync(join(process.cwd(), "docs", "policies-draft.md"), "utf8")).toBe(policiesMarkdown());
  });

  test("the five pages the footer links to exist", () => {
    expect(policySlugs.sort()).toEqual(["delivery", "livestock", "privacy", "returns", "terms"]);
  });

  test("every link points to a policy page that exists", () => {
    const links = texts().flatMap((t) => parseInline(t).filter((n) => n.type === "link"));
    expect(links.length).toBeGreaterThan(0);
    for (const l of links) expect(policySlugs).toContain((l as { href: string }).href.replace("/policies/", ""));
  });

  test("values still to be confirmed are marked, and the markup leaves no stray brackets or asterisks", () => {
    const nodes = texts().flatMap((t) => parseInline(t));
    expect(nodes.filter((n) => n.type === "tbc").length).toBeGreaterThan(10);
    for (const n of nodes) if (n.type === "text") expect(n.text).not.toMatch(/\[\[|\]\]|\*\*/);
  });

  test("parseInline reads bold, code, links and values to be confirmed", () => {
    expect(parseInline("A **b** `c` [d](/policies/terms) [[7 days]] [[Email to be confirmed]].")).toEqual([
      { type: "text", text: "A " },
      { type: "strong", text: "b" },
      { type: "text", text: " " },
      { type: "code", text: "c" },
      { type: "text", text: " " },
      { type: "link", text: "d", href: "/policies/terms" },
      { type: "text", text: " " },
      { type: "tbc", text: "7 days", suffix: true },
      { type: "text", text: " " },
      { type: "tbc", text: "Email to be confirmed", suffix: false },
      { type: "text", text: "." },
    ]);
  });

  test("the livestock terms say they are a draft, and the accepted text covers the summary and the guarantee page", () => {
    const terms = livestockTermsText(DEFAULT_STORE_DETAILS);
    expect(terms).toMatch(/^Draft: to be confirmed by Coral Fanatics\./);
    const accepted = livestockTermsAccepted(DEFAULT_STORE_DETAILS);
    expect(accepted.startsWith(terms)).toBe(true);
    expect(accepted).toContain("What isn't covered");
    expect(accepted).not.toMatch(/\[\[|\*\*/);
    expect(termsVersion(accepted)).toMatch(/^[0-9a-f]{12}$/);
  });

  test("the default terms version is unchanged by the move to stored details", () => {
    expect(termsVersion(livestockTermsAccepted(DEFAULT_STORE_DETAILS))).toBe("be5cc033e906");
  });

  test("a saved blank is shown without (to be confirmed) and makes a new version", () => {
    const d = withDefaults({ livestockReportWindow: "24 hours" });
    expect(livestockTermsText(d)).toContain("within 24 hours of delivery");
    expect(livestockTermsText(d)).not.toContain("24 hours (to be confirmed)");
    const nodes = blockTexts(policyPagesFor(d).livestock).flatMap((t) => parseInline(t));
    expect(nodes).toContainEqual({ type: "strong", text: "24 hours" });
    expect(nodes.some((n) => n.type === "tbc" && n.text === "24 hours")).toBe(false);
    expect(termsVersion(livestockTermsAccepted(d))).not.toBe("be5cc033e906");
  });

  test("the delivery page follows the fee", () => {
    const neverFree = blockTexts(policyPagesFor(withDefaults({ freeFromCents: 0 })).delivery).join("\n");
    expect(neverFree).toContain("**S$15**");
    expect(neverFree).not.toContain("or more");
    const free = blockTexts(policyPagesFor(withDefaults({ deliveryFeeCents: 0 })).delivery).join("\n");
    expect(free).toContain("Delivery is free.");
  });
});
