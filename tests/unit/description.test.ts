import { describe, expect, test } from "vitest";
import { parseDescription, plainDescription } from "@/modules/catalog/description";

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

describe("plainDescription", () => {
  test("drops the bold marks and keeps the words", () => {
    expect(plainDescription("A **hardy** coral.")).toBe("A hardy coral.");
  });

  test("a link becomes its text, without the address", () => {
    expect(plainDescription("See our [care guide](https://coralfanatics.com.sg/care) first.")).toBe("See our care guide first.");
  });

  test("line breaks, blank lines and bullets become single spaces", () => {
    expect(plainDescription("First line\nsecond line.\n\n- High light\n- Strong flow\r\n\r\nLast.")).toBe(
      "First line second line. High light Strong flow Last.",
    );
  });

  test("stray marks the editor wouldn't format are dropped too", () => {
    expect(plainDescription("Half **bold and *one star, `code` and __under__")).toBe("Half bold and one star, code and under");
  });

  test("empty and blank text give an empty string", () => {
    expect(plainDescription("")).toBe("");
    expect(plainDescription(" \n\n \t")).toBe("");
  });
});
