import { describe, expect, test } from "vitest";
import { CORAL_SORTS, coralQueryToParams, parseCoralQuery, type CoralQuery } from "@/modules/livestock/list-query";
import { sortOptions, type TableColumn } from "@/components/admin/table/types";
import { firstParams, parseDayRange, parseIntRange, parseList, parseMoneyRange, parseSort } from "@/modules/shared/table-query";

describe("address parsing", () => {
  test("money ranges are read in dollars and kept in cents", () => {
    expect(parseMoneyRange("50~200.5")).toEqual({ from: 5000, to: 20050 });
    expect(parseMoneyRange("~80")).toEqual({ to: 8000 });
    expect(parseMoneyRange("abc~-3")).toBeUndefined();
    expect(parseMoneyRange(undefined)).toBeUndefined();
  });

  test("a Singapore day runs midnight to midnight, Singapore time", () => {
    const r = parseDayRange("2026-11-30~2026-11-30");
    expect(r?.from?.toISOString()).toBe("2026-11-29T16:00:00.000Z");
    expect(r?.to?.toISOString()).toBe("2026-11-30T15:59:59.999Z");
    expect(parseDayRange("2026-13-45~")).toBeUndefined();
    expect(parseDayRange("2026-02-30~2026-03-01")).toEqual({ to: new Date("2026-03-01T15:59:59.999Z") });
  });

  test("lists are trimmed, de-duplicated, checked and capped", () => {
    const ok = (v: string) => /^[a-z]+$/.test(v);
    expect(parseList(" a,b,a ,", ok)).toEqual(["a", "b"]);
    expect(parseList("A,1", ok)).toBeUndefined();
    const letters = (n: number) => [...n.toString(26)].map((c) => String.fromCharCode(97 + parseInt(c, 26))).join("");
    const many = Array.from({ length: 500 }, (_, i) => `v${letters(i)}`);
    expect(new Set(many).size).toBe(500);
    expect(parseList(many.join(","), ok)).toEqual(many.slice(0, 100));
  });

  test("unknown sort keys and directions are ignored", () => {
    expect(parseSort("password", "asc", CORAL_SORTS)).toBeUndefined();
    expect(parseSort("price", "sideways", CORAL_SORTS)).toEqual({ key: "price", dir: "asc" });
    expect(parseSort("sold", "desc", CORAL_SORTS)).toEqual({ key: "sold", dir: "desc" });
  });

  test("a hostile address gives an empty query, not an error", () => {
    expect(parseCoralQuery({ status: "BOGUS", price: "abc", sort: "password", cat: "'; drop table", listed: "x", days: "-4~z" })).toEqual({
      view: "board",
    });
  });

  test("the address round-trips", () => {
    const q: CoralQuery = {
      status: ["SOLD", "AVAILABLE"],
      q: "fox",
      id: "0142",
      categoryIds: ["clx0000000000000000000001"],
      speciesIds: ["clx0000000000000000000002", "clx0000000000000000000003"],
      price: { from: 5000, to: 20050 },
      paid: { to: 8000 },
      listed: parseDayRange("2026-11-01~2026-11-30"),
      sold: parseDayRange("2026-11-30~"),
      days: { from: 30 },
      photos: "missing",
      sort: { key: "price", dir: "desc" },
      view: "table",
    };
    expect(parseCoralQuery(Object.fromEntries(coralQueryToParams(q)))).toEqual(q);
  });

  test("photos=missing is the only photos filter", () => {
    expect(parseCoralQuery({ photos: "missing" }).photos).toBe("missing");
    expect(parseCoralQuery({ photos: "yes" }).photos).toBeUndefined();
  });

  test("status lists and ALL", () => {
    expect(parseCoralQuery({ status: "SOLD,AVAILABLE" }).status).toEqual(["SOLD", "AVAILABLE"]);
    expect(parseCoralQuery({ status: "ALL" }).status).toBeUndefined();
    expect(parseCoralQuery({ status: ["RESERVED", "SOLD"] }).status).toEqual(["RESERVED"]);
  });
});

describe("range order and repeated params", () => {
  test("a range entered back to front is swapped", () => {
    expect(parseMoneyRange("200~50")).toEqual({ from: 5000, to: 20000 });
    expect(parseIntRange("30~5")).toEqual({ from: 5, to: 30 });
    const days = parseDayRange("2026-11-30~2026-11-01");
    expect(days?.from?.toISOString()).toBe("2026-10-31T16:00:00.000Z");
    expect(days?.to?.toISOString()).toBe("2026-11-30T15:59:59.999Z");
    // One-sided and already-ordered ranges are unchanged.
    expect(parseMoneyRange("50~200")).toEqual({ from: 5000, to: 20000 });
    expect(parseIntRange("~5")).toEqual({ to: 5 });
  });

  test("firstParams takes the first value of each repeated param", () => {
    expect(firstParams(new URLSearchParams("status=SOLD&status=AVAILABLE&q=x"))).toEqual({ status: "SOLD", q: "x" });
  });
});

describe("sort words", () => {
  test("a column can name its own sort words", () => {
    const cols: TableColumn[] = [
      { key: "status", label: "Status", sort: "status", sortWords: { asc: "Draft first", desc: "Unavailable first" } },
      { key: "price", label: "Price", sort: "price", filter: { kind: "range", param: "price", unit: "money" } },
    ];
    expect(sortOptions(cols)).toEqual([
      { value: "status:asc", label: "Status, Draft first" },
      { value: "status:desc", label: "Status, Unavailable first" },
      { value: "price:asc", label: "Price, low to high" },
      { value: "price:desc", label: "Price, high to low" },
    ]);
  });
});
