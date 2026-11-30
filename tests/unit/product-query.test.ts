import { describe, expect, test } from "vitest";
import { describeProductFilters, parseProductQuery, PRODUCT_SORTS, productQueryToParams, type ProductQuery } from "@/modules/catalog/product-query";
import { parseDayRange } from "@/modules/shared/table-query";

describe("product list address", () => {
  test("a hostile address gives an empty query, not an error", () => {
    expect(
      parseProductQuery({
        status: "BOGUS",
        price: "abc",
        sort: "password",
        cat: "'; drop table",
        type: "FISH",
        stock: "plenty",
        photos: "all",
        updated: "x",
        brand: "1=1",
      }),
    ).toEqual({ view: "table" });
  });

  test("status lists, ALL and unreadable values", () => {
    expect(parseProductQuery({ status: "DRAFT,PUBLISHED" }).status).toEqual(["DRAFT", "PUBLISHED"]);
    expect(parseProductQuery({ status: "ALL" }).status).toBeUndefined();
    expect(parseProductQuery({ status: "SOLD" }).status).toBeUndefined();
  });

  test("type, stock and photos keep only known values", () => {
    const q = parseProductQuery({ type: "QUANTITY,bogus", stock: "low,out,nope", photos: "missing" });
    expect(q.types).toEqual(["QUANTITY"]);
    expect(q.stock).toEqual(["low", "out"]);
    expect(q.photos).toBe("missing");
  });

  test("a price range entered back to front is swapped", () => {
    expect(parseProductQuery({ price: "200~50" }).price).toEqual({ from: 5000, to: 20000 });
  });

  test("unknown sort keys are ignored; every listed key is read", () => {
    expect(parseProductQuery({ sort: "password" }).sort).toBeUndefined();
    for (const key of PRODUCT_SORTS) expect(parseProductQuery({ sort: key, dir: "desc" }).sort).toEqual({ key, dir: "desc" });
  });

  test("the address round-trips", () => {
    const q: ProductQuery = {
      status: ["DRAFT", "PUBLISHED"],
      q: "tang",
      categoryIds: ["clx0000000000000000000001"],
      types: ["QUANTITY", "SPECIMEN"],
      brandIds: ["clx0000000000000000000002"],
      price: { from: 5000, to: 20050 },
      stock: ["low", "out"],
      photos: "missing",
      updated: parseDayRange("2026-11-01~2026-11-30"),
      sort: { key: "stock", dir: "asc" },
      view: "grid",
    };
    expect(parseProductQuery(Object.fromEntries(productQueryToParams(q)))).toEqual(q);
  });

  test("filters are described in plain words", () => {
    const names = { categories: new Map([["c1", "Fish"]]), brands: new Map([["b1", "Red Sea"]]) };
    const text = describeProductFilters(
      { q: "tang", categoryIds: ["c1"], brandIds: ["b1"], types: ["SPECIMEN"], stock: ["low"], photos: "missing", price: { from: 5000 } },
      names,
    ).map((f) => f.text);
    expect(text).toEqual(["Search: tang", "Category: Fish", "Type: Unique", "Brand: Red Sea", "Price: from S$50.00", "Stock: Low", "Photos: Missing"]);
  });
});
