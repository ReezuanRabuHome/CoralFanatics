import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { policies } from "@/config/placeholders";
import { livestockTermsAccepted, parseInline, policiesMarkdown, policyPages, policySlugs } from "@/modules/policies/content";
import { termsVersion } from "@/modules/checkout/rules";

const texts = () => policySlugs.flatMap((s) => policyPages[s].blocks.flatMap((b) => ("p" in b ? [b.p] : "ul" in b ? b.ul : "ol" in b ? b.ol : [])));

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
    expect(policies.livestockTerms).toMatch(/^Draft: to be confirmed by Coral Fanatics\./);
    const accepted = livestockTermsAccepted();
    expect(accepted.startsWith(policies.livestockTerms)).toBe(true);
    expect(accepted).toContain("What isn't covered");
    expect(accepted).not.toMatch(/\[\[|\*\*/);
    expect(termsVersion(accepted)).toMatch(/^[0-9a-f]{12}$/);
  });
});
