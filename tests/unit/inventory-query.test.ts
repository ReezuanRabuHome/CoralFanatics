import { describe, expect, test } from "vitest";
import {
  describeMovementFilters,
  describeStockFilters,
  MOVEMENT_EXPORT_LIMIT,
  MOVEMENT_PAGE_LIMIT,
  movementExportNote,
  movementQueryToParams,
  movementTruncationNote,
  parseMovementQuery,
  parseStockQuery,
  STOCK_SORTS,
  stockQueryToParams,
} from "@/modules/inventory/query";

const ID = "ckx1y2z3a4b5c6d7e8f9g0h1";
const ID2 = "ckx1y2z3a4b5c6d7e8f9g0h2";

describe("stock list address", () => {
  test("a hostile address gives an empty query, not an error", () => {
    expect(parseStockQuery({ cat: "'; drop table", product: "1=1", state: "plenty", sort: "password", dir: "sideways", q: undefined })).toEqual({});
  });

  test("a round trip keeps every filter", () => {
    const q = parseStockQuery({ q: "pump", cat: `${ID},${ID2}`, product: ID, state: "low,out", sort: "onHand", dir: "desc" });
    expect(q).toEqual({ q: "pump", categoryIds: [ID, ID2], productIds: [ID], state: ["low", "out"], sort: { key: "onHand", dir: "desc" } });
    expect(parseStockQuery(Object.fromEntries(stockQueryToParams(q)))).toEqual(q);
  });

  test("the published-only filter round trips, and only 1 turns it on", () => {
    const q = parseStockQuery({ state: "low,out", published: "1" });
    expect(q.published).toBe(true);
    expect(stockQueryToParams(q).toString()).toBe("state=low%2Cout&published=1");
    expect(parseStockQuery({ published: "yes" }).published).toBeUndefined();
    expect(describeStockFilters({ published: true }, { categories: new Map(), products: new Map() })).toEqual([
      { param: "published", text: "Published products only" },
    ]);
  });

  test("unknown values are dropped, known ones kept", () => {
    const q = parseStockQuery({ state: "low,bogus,ok", cat: `${ID},not an id!` });
    expect(q.state).toEqual(["low", "ok"]);
    expect(q.categoryIds).toEqual([ID]);
  });

  test("every sort key is read; an unknown one is not; the search is cut at 100 characters", () => {
    for (const key of STOCK_SORTS) expect(parseStockQuery({ sort: key }).sort).toEqual({ key, dir: "asc" });
    expect(parseStockQuery({ sort: "password" }).sort).toBeUndefined();
    expect(parseStockQuery({ q: "x".repeat(300) }).q).toHaveLength(100);
  });

  test("filters are described for the export", () => {
    const names = { categories: new Map([[ID, "Fish"]]), products: new Map<string, string>() };
    expect(describeStockFilters({ categoryIds: [ID, ID2], state: ["out"] }, names).map((f) => f.text)).toEqual(["Category: Fish, (removed)", "Stock: Out"]);
  });
});

describe("stock history address", () => {
  test("a hostile address gives an empty query", () => {
    expect(parseMovementQuery({ product: "x'--", type: "REFUND", user: "<script>", on: "yesterday", ref: undefined })).toEqual({});
  });

  test("a round trip keeps every filter", () => {
    const q = parseMovementQuery({ product: ID, type: "RECEIVED,DAMAGE", user: ID2, on: "2026-01-02~2026-01-09", ref: "PO-9" });
    expect(q.types).toEqual(["RECEIVED", "DAMAGE"]);
    expect(movementQueryToParams(q).toString()).toBe(`product=${ID}&type=RECEIVED%2CDAMAGE&user=${ID2}&on=2026-01-02%7E2026-01-09&ref=PO-9`);
    expect(parseMovementQuery(Object.fromEntries(movementQueryToParams(q)))).toEqual(q);
  });

  test("a date range entered back to front is swapped", () => {
    const q = parseMovementQuery({ on: "2026-02-10~2026-02-01" });
    expect(q.on!.from!.getTime()).toBeLessThan(q.on!.to!.getTime());
    expect(movementQueryToParams(q).get("on")).toBe("2026-02-01~2026-02-10");
  });

  test("unknown types are ignored, and a long reference is cut", () => {
    expect(parseMovementQuery({ type: "RECEIVED,REFUND" }).types).toEqual(["RECEIVED"]);
    expect(parseMovementQuery({ type: "REFUND" }).types).toBeUndefined();
    expect(parseMovementQuery({ ref: "r".repeat(500) }).reference).toHaveLength(100);
    expect(describeMovementFilters({ reference: "abc" }, { products: new Map(), users: new Map() })).toEqual([
      { param: "ref", text: "Reference contains: abc" },
    ]);
  });
});

describe("the movement caps", () => {
  test("the page shows 500 and the export up to 5,000, and both say so when cut", () => {
    expect(MOVEMENT_PAGE_LIMIT).toBe(500);
    expect(MOVEMENT_EXPORT_LIMIT).toBe(5000);
    expect(movementTruncationNote(500)).toBe("Showing the newest 500. Export or narrow the dates to see more.");
    expect(movementExportNote(5000)).toBe("Only the newest 5,000 matching changes. Narrow the dates to see the rest.");
  });
});
