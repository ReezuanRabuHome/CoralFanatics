import { describe, expect, test } from "vitest";
import { escapeLike, searchTerms } from "@/modules/storefront/search-terms";

describe("searchTerms", () => {
  test("lower-cases and splits on any white space", () => {
    expect(searchTerms("  Lime   ACROPORA\tcoral\n")).toEqual(["lime", "acropora", "coral"]);
  });
  test("an empty or blank query has no words", () => {
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms("   \t ")).toEqual([]);
  });
  test("keeps at most 8 words", () => {
    expect(searchTerms("a b c d e f g h i j")).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
  });
  test("cuts each word to 40 characters", () => {
    expect(searchTerms("x".repeat(100))).toEqual(["x".repeat(40)]);
  });
});

describe("searchTerms control characters", () => {
  test("strips NUL and other control characters, which Postgres refuses in text", () => {
    expect(searchTerms("\u0000ab")).toEqual(["ab"]);
    expect(searchTerms("a\u0001b\u007Fc")).toEqual(["abc"]);
    expect(searchTerms("\u0000")).toEqual([]);
    expect(searchTerms("lime\u0000 acro\u001Fpora")).toEqual(["lime", "acropora"]);
  });
});

describe("escapeLike", () => {
  test("escapes backslash, percent and underscore", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("a_b")).toBe("a\\_b");
    expect(escapeLike("a\\b")).toBe("a\\\\b");
    expect(escapeLike("\\%_")).toBe("\\\\\\%\\_");
  });
  test("leaves other characters alone", () => {
    expect(escapeLike("lime acropora-1")).toBe("lime acropora-1");
  });
});
