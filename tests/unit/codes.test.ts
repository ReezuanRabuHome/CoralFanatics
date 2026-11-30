import { describe, expect, test } from "vitest";
import { formatSpecimenCode, isValidCategoryCode } from "@/modules/livestock/codes";

describe("formatSpecimenCode", () => {
  test("pads to four digits", () => {
    expect(formatSpecimenCode("SFT", 7)).toBe("CF-SFT-0007");
    expect(formatSpecimenCode("SPS", 142)).toBe("CF-SPS-0142");
    expect(formatSpecimenCode("SPS", 9999)).toBe("CF-SPS-9999");
  });

  test("grows to five digits after 9999", () => {
    expect(formatSpecimenCode("SPS", 10000)).toBe("CF-SPS-10000");
  });
});

describe("isValidCategoryCode", () => {
  test("accepts three capital letters", () => {
    expect(isValidCategoryCode("SFT")).toBe(true);
  });

  test.each(["sft", "SF", "SFTX", "S1T", "", " SFT"])("rejects %j", (code) => {
    expect(isValidCategoryCode(code)).toBe(false);
  });
});
