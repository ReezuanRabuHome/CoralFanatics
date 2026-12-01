import { describe, expect, test } from "vitest";
import {
  addDays,
  averageCents,
  bucketLabel,
  bucketOf,
  bucketsBetween,
  monthStart,
  parseReportQuery,
  rangeInstants,
  reportQueryToParams,
  weekStart,
} from "@/modules/reports/range";
import { sgDay } from "@/modules/shared/table-query";

/** Report date bucketing (Phase 6 Task 4): Singapore days, weeks starting Monday, calendar months. */

describe("report buckets", () => {
  test("Singapore day buckets across midnight", () => {
    // 23:59:59.999 on 30 Nov in Singapore is still 30 Nov; one millisecond later it is 1 Dec, while UTC is still 30 Nov.
    const before = new Date("2026-11-30T15:59:59.999Z");
    const after = new Date("2026-11-30T16:00:00.000Z");
    expect(sgDay(before)).toBe("2026-11-30");
    expect(sgDay(after)).toBe("2026-12-01");
    expect(bucketOf(sgDay(before), "day")).toBe("2026-11-30");
    expect(bucketOf(sgDay(after), "day")).toBe("2026-12-01");
    // Midnight is also a month edge here: the same two instants fall in November and December.
    expect(bucketOf(sgDay(before), "month")).toBe("2026-11-01");
    expect(bucketOf(sgDay(after), "month")).toBe("2026-12-01");
    // …and both in the week that starts on Monday 30 Nov.
    expect(bucketOf(sgDay(before), "week")).toBe("2026-11-30");
    expect(bucketOf(sgDay(after), "week")).toBe("2026-11-30");
    // The range of Singapore days as instants: from Singapore midnight to the last millisecond of the last day.
    expect(rangeInstants({ from: "2026-11-01", to: "2026-12-01" })).toEqual({
      from: new Date("2026-10-31T16:00:00.000Z"),
      to: new Date("2026-12-01T15:59:59.999Z"),
    });
  });

  test("weeks start on Monday", () => {
    expect(weekStart("2026-11-30")).toBe("2026-11-30"); // a Monday is its own week
    expect(weekStart("2026-12-01")).toBe("2026-11-30"); // Tuesday
    expect(weekStart("2026-12-06")).toBe("2026-11-30"); // Sunday ends the week, not starts it
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2027-01-01")).toBe("2026-12-28"); // across a year edge
    expect(weekStart("2028-03-01")).toBe("2028-02-28"); // across a leap day (Wed 1 Mar 2028)
    expect(bucketsBetween("2026-11-01", "2026-12-01", "week")).toEqual(["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(bucketLabel("2026-11-30", "week")).toBe("Week of Mon 30 Nov 2026");
  });

  test("month edges", () => {
    expect(monthStart("2026-12-31")).toBe("2026-12-01");
    expect(monthStart("2026-12-01")).toBe("2026-12-01");
    expect(bucketsBetween("2026-11-15", "2027-02-03", "month")).toEqual(["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"]);
    expect(bucketsBetween("2028-02-27", "2028-03-01", "day")).toEqual(["2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(bucketsBetween("2026-11-01", "2026-12-01", "day")).toHaveLength(31);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(bucketLabel("2026-12-01", "month")).toBe("Dec 2026");
    expect(bucketLabel("2026-12-01", "day")).toBe("Tue 1 Dec 2026");
  });

  test("the address: the last 30 Singapore days by default, bad values dropped, days in order", () => {
    // 00:30 on 2 Dec in Singapore (16:30 on 1 Dec UTC): today is 2 Dec, so the range starts 3 Nov.
    const now = new Date("2026-12-01T16:30:00Z");
    expect(parseReportQuery({}, now)).toEqual({ report: "sales", from: "2026-11-03", to: "2026-12-02", group: "day" });
    expect(parseReportQuery({ report: "payments", from: "2026-11-01", to: "2026-11-30", group: "week" }, now)).toEqual({
      report: "payments",
      from: "2026-11-01",
      to: "2026-11-30",
      group: "week",
    });
    // Entered newest first: swapped. Not real dates, unknown reports and groups: the defaults.
    expect(parseReportQuery({ from: "2026-11-30", to: "2026-11-01" }, now)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(parseReportQuery({ report: "nope", group: "year", from: "2026-02-30", to: "x" }, now)).toEqual({
      report: "sales",
      from: "2026-11-03",
      to: "2026-12-02",
      group: "day",
    });
    // Only one side given: the other comes from the default.
    expect(parseReportQuery({ from: "2026-10-01" }, now)).toMatchObject({ from: "2026-10-01", to: "2026-12-02" });
    expect(parseReportQuery({ to: "2026-11-10" }, now)).toMatchObject({ from: "2026-10-12", to: "2026-11-10" });
    expect(reportQueryToParams({ report: "sales", from: "2026-11-01", to: "2026-11-30", group: "month" }).toString()).toBe(
      "report=sales&from=2026-11-01&to=2026-11-30&group=month",
    );
  });

  test("average order value: net over orders to the cent, none without orders", () => {
    expect(averageCents(33_500, 6)).toBe(5583);
    expect(averageCents(1001, 2)).toBe(501); // half a cent rounds up
    expect(averageCents(0, 1)).toBe(0);
    expect(averageCents(1000, 0)).toBeNull();
  });
});
