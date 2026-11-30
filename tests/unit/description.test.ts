import { describe, expect, test } from "vitest";
import { parseDescription } from "@/modules/catalog/description";

describe("parseDescription", () => {
  test("splits paragraphs on blank lines", () => {
    expect(parseDescription("First.\n\nSecond.")).toEqual([
      { type: "p", children: [{ type: "text", text: "First." }] },
      { type: "p", children: [{ type: "text", text: "Second." }] },
    ]);
  });

  test("lines starting with '- ' become a list", () => {
    expect(parseDescription("- High light\n- Strong flow")).toEqual([
      { type: "ul", items: [[{ type: "text", text: "High light" }], [{ type: "text", text: "Strong flow" }]] },
    ]);
  });

  test("**bold** and http(s) links", () => {
    expect(parseDescription("A **hardy** coral, see [care](https://example.com/care).")).toEqual([
      {
        type: "p",
        children: [
          { type: "text", text: "A " },
          { type: "strong", text: "hardy" },
          { type: "text", text: " coral, see " },
          { type: "link", text: "care", href: "https://example.com/care" },
          { type: "text", text: "." },
        ],
      },
    ]);
  });

  test("other link schemes stay plain text", () => {
    expect(JSON.stringify(parseDescription("[x](javascript:alert(1))"))).not.toContain('"link"');
  });

  test("HTML is kept as text, never markup", () => {
    expect(parseDescription("<script>alert(1)</script>")).toEqual([{ type: "p", children: [{ type: "text", text: "<script>alert(1)</script>" }] }]);
  });

  test("large input parses quickly", () => {
    const big = "Word **bold** [l](https://e.com) ".repeat(300);
    const t = performance.now();
    parseDescription(big);
    expect(performance.now() - t).toBeLessThan(50);
  });
});
