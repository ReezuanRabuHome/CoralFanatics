import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { blankRow, VariantRows } from "@/app/admin/(app)/products/VariantRows";

const ids = (html: string) => [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
const render = (n: number) =>
  renderToStaticMarkup(
    createElement(VariantRows, { rows: Array.from({ length: n }, blankRow), onChange: () => {}, productName: "", priceLocked: false, canAdd: true }),
  );

describe("size block ids", () => {
  it("are unique across sizes", () => {
    const found = ids(render(3));
    expect(found.length).toBeGreaterThan(3);
    expect(new Set(found).size).toBe(found.length);
  });
  it("don't depend on how many rows were made before (server render vs browser render)", () => {
    const first = ids(render(2));
    blankRow();
    blankRow();
    expect(ids(render(2))).toEqual(first);
  });
});
