import { describe, expect, test } from "vitest";
import {
  DEFAULT_SORT_LABEL,
  describeMemberFilters,
  describeMemberSort,
  MEMBER_SORTS,
  memberQueryToParams,
  parseMemberQuery,
} from "@/modules/memberships/query";

/** The Members list's address (memberships design): filters and sort read the same way by the page, the export and the tests. */
describe("the Members list address", () => {
  test("parse and back again", () => {
    const address = "q=tan&status=ACTIVE%2CENDING_SOON&ends=2027-01-01%7E2027-12-31&rate=5%7E20&sort=saved&dir=desc";
    const q = parseMemberQuery(Object.fromEntries(new URLSearchParams(address)));
    expect(q).toEqual({
      q: "tan",
      status: ["ACTIVE", "ENDING_SOON"],
      ends: { from: new Date("2026-12-31T16:00:00Z"), to: new Date("2027-12-31T15:59:59.999Z") },
      rate: { from: 5, to: 20 },
      sort: { key: "saved", dir: "desc" },
    });
    expect(memberQueryToParams(q).toString()).toBe(address);
    expect(parseMemberQuery(Object.fromEntries(memberQueryToParams(q)))).toEqual(q);
  });

  test("unknown statuses and sorts are dropped; the search is capped at 100 characters", () => {
    expect(parseMemberQuery({ status: "ACTIVE,LAPSED,ENDED" }).status).toEqual(["ACTIVE", "ENDED"]);
    expect(parseMemberQuery({ status: "LAPSED" })).toEqual({});
    expect(parseMemberQuery({ sort: "email" })).toEqual({});
    expect(parseMemberQuery({ q: "x".repeat(150) }).q).toHaveLength(100);
    expect(parseMemberQuery({})).toEqual({});
    expect(MEMBER_SORTS).toEqual(["name", "ends", "orders", "saved"]);
  });

  test("filters and sort in plain words", () => {
    const q = parseMemberQuery({ q: "tan", status: "ENDING_SOON,ENDED", rate: "10~", ends: "2027-01-01~2027-03-31" });
    expect(describeMemberFilters(q)).toEqual([
      { param: "q", text: "Search: tan" },
      { param: "status", text: "Status: Ending soon, Ended" },
      { param: "ends", text: "Ends: 1 Jan 2027 – 31 Mar 2027" },
      { param: "rate", text: "Rate: from 10%" },
    ]);
    expect(DEFAULT_SORT_LABEL).toBe("Ends, soonest first");
    expect(describeMemberSort(undefined)).toBe(DEFAULT_SORT_LABEL);
    expect(describeMemberSort({ key: "saved", dir: "desc" })).toBe("Saved, high to low / Z to A / newest first");
  });
});
