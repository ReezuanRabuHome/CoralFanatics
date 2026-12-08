import { describe, expect, test } from "vitest";
import { memberDiscount } from "@/modules/memberships/discount";
import {
  appliedText,
  coversText,
  ENDED_CODE,
  isCode,
  isUsable,
  membershipState,
  normaliseCode,
  renewalEnd,
  renewedEnd,
  startsOnMessage,
  STATE_LABEL,
  suggestCode,
  uncoveredText,
  coverageNote,
  COVERS_NOTHING,
  recheckAnswer,
  UNKNOWN_CODE,
  yearLessADay,
} from "@/modules/memberships/rules";

/** Memberships design: the code, the dates, the states and the discount, with no database. */
describe("member codes", () => {
  test("codes are trimmed and upper-cased; spaces, symbols and lengths outside 4 to 20 are not codes", () => {
    expect(normaliseCode(" tan88 ")).toBe("TAN88");
    expect(isCode("TAN88")).toBe(true);
    expect(isCode("TAN 88")).toBe(false);
    expect(isCode("AB1")).toBe(false);
    expect(isCode("A".repeat(21))).toBe(false);
    expect(isCode("TAN-88")).toBe(false);
    expect(isCode("tan88")).toBe(false);
    expect(isCode("A".repeat(20))).toBe(true);
  });

  test("the suggestion is the name's first word and two digits", () => {
    expect(suggestCode("Tan Wei Ming", () => "88")).toBe("TAN88");
    expect(suggestCode("Alexandria Rose", () => "12")).toBe("ALEXANDR12");
    expect(suggestCode("李明", () => "40")).toBe("CF40");
    expect(suggestCode("  José Lim", () => "07")).toBe("JOSE07");
    expect(suggestCode("A Tan", () => "11")).toBe("CF11");
    expect(suggestCode("", () => "55")).toBe("CF55");
    for (const s of [
      suggestCode("Tan Wei Ming", () => "88"),
      suggestCode("Alexandria Rose", () => "12"),
      suggestCode("李明", () => "40"),
      suggestCode("A Tan", () => "11"),
      suggestCode("O'Neil", () => "30"),
    ])
      expect(isCode(s)).toBe(true);
  });
});

describe("membership dates", () => {
  test("a year less a day, and renewals", () => {
    expect(yearLessADay("2026-12-08")).toBe("2027-12-07");
    expect(yearLessADay("2028-02-29")).toBe("2029-02-28");
    expect(yearLessADay("2027-01-01")).toBe("2027-12-31");
    expect(renewedEnd({ endsOn: "2027-12-07", ended: false }, "2027-11-30")).toBe("2028-12-07");
    expect(renewedEnd({ endsOn: "2027-01-10", ended: true }, "2027-03-01")).toBe("2028-02-29");
  });

  test("Renew counts from the end, from today once ended or past, and from the start before it starts", () => {
    const m = { startsOn: "2026-12-08", endsOn: "2027-12-07", ended: false };
    expect(renewalEnd(m, "2027-11-30")).toBe("2028-12-07");
    expect(renewalEnd({ ...m, ended: true }, "2027-03-01")).toBe("2028-02-29");
    expect(renewalEnd(m, "2027-12-10")).toBe("2028-12-09");
    expect(renewalEnd({ startsOn: "2027-02-01", endsOn: "2027-02-10", ended: true }, "2026-12-08")).toBe("2028-01-31");
  });

  test("states by Singapore day", () => {
    const m = { startsOn: "2026-12-08", endsOn: "2027-12-07", endedAt: null };
    expect(membershipState(m, "2026-12-07")).toBe("NOT_STARTED");
    expect(membershipState(m, "2026-12-08")).toBe("ACTIVE");
    expect(membershipState(m, "2027-11-23")).toBe("ACTIVE");
    expect(membershipState(m, "2027-11-24")).toBe("ENDING_SOON");
    expect(membershipState(m, "2027-12-07")).toBe("ENDING_SOON");
    expect(membershipState(m, "2027-12-08")).toBe("ENDED");
    expect(membershipState({ ...m, endedAt: new Date("2027-01-01T02:00:00Z") }, "2027-01-01")).toBe("ENDED");
    expect(isUsable("ACTIVE")).toBe(true);
    expect(isUsable("ENDING_SOON")).toBe(true);
    expect(isUsable("ENDED")).toBe(false);
    expect(isUsable("NOT_STARTED")).toBe(false);
    expect(STATE_LABEL).toEqual({ NOT_STARTED: "Starts later", ACTIVE: "Active", ENDING_SOON: "Ending soon", ENDED: "Ended" });
  });
});

describe("checkout words", () => {
  test("covers words", () => {
    expect(coversText(10, "all")).toBe("10% off items");
    expect(coversText(10, ["Equipment", "Additives"])).toBe("10% off equipment and additives");
    expect(coversText(5, ["Corals", "Marine life", "Additives"])).toBe("5% off corals, marine life and additives");
    expect(coversText(15, ["Additives"])).toBe("15% off additives");
    expect(appliedText("10% off items")).toBe("Member code applied: 10% off items");
    expect(startsOnMessage("2027-01-01")).toBe("This membership starts on 1 January 2027.");
    expect(UNKNOWN_CODE).toBe("We don't recognise this code. Check it, or ask us in the shop.");
    expect(ENDED_CODE).toBe("This membership has ended. Ask us in the shop to renew it.");
    expect(uncoveredText(["CF-SPS-0142"])).toBe("The member discount doesn't cover: CF-SPS-0142.");
    expect(uncoveredText(["CF-SPS-0142", "250 ml"])).toBe("The member discount doesn't cover: CF-SPS-0142, 250 ml.");
  });

  test("a code that takes nothing off says so plainly, instead of listing every item", () => {
    expect(COVERS_NOTHING).toBe("This membership doesn't cover the items in your bag.");
    expect(coverageNote(0, ["CF-SPS-0142"])).toBe(COVERS_NOTHING);
    expect(coverageNote(360, ["CF-SPS-0142"])).toBe("The member discount doesn't cover: CF-SPS-0142.");
    expect(coverageNote(360, [])).toBeNull();
  });
});

describe("the member discount", () => {
  const all = { all: true } as const;
  const line = (lineCents: number, sectionId: string | null = "corals") => ({ label: "x", lineCents, sectionId });

  test("the discount covers only the chosen sections, rounded half up", () => {
    expect(memberDiscount([line(16_300)], 10, all).discountCents).toBe(1_630);
    expect(memberDiscount([line(5)], 10, all).discountCents).toBe(1);
    expect(memberDiscount([line(4)], 10, all).discountCents).toBe(0);
    expect(memberDiscount([line(1_999)], 15, all).discountCents).toBe(300);
    expect(
      memberDiscount(
        [
          { label: "CF-SPS-0142", lineCents: 5_000, sectionId: "corals" },
          { label: "Coral Frag Glue", lineCents: 2_400, sectionId: "equip" },
        ],
        15,
        { all: false, sectionIds: ["equip"] },
      ),
    ).toEqual({ discountCents: 360, coveredCents: 2_400, uncovered: ["CF-SPS-0142"] });
  });

  test("everything covers items with no section; a chosen set doesn't", () => {
    expect(memberDiscount([line(1_000, null)], 10, all)).toEqual({ discountCents: 100, coveredCents: 1_000, uncovered: [] });
    expect(memberDiscount([{ label: "Odd", lineCents: 1_000, sectionId: null }], 10, { all: false, sectionIds: ["equip"] })).toEqual({
      discountCents: 0,
      coveredCents: 0,
      uncovered: ["Odd"],
    });
  });
});

describe("re-checking an applied code when the bag changes", () => {
  test("a new answer is applied; only a real refusal removes the code; too many checks or a lost answer keep it", () => {
    expect(recheckAnswer({ ok: true })).toBe("apply");
    expect(recheckAnswer({ ok: false, code: "MEMBER_CODE" })).toBe("remove");
    expect(recheckAnswer({ ok: false, code: "TOO_MANY" })).toBe("keep");
    expect(recheckAnswer(null)).toBe("keep");
  });
});
