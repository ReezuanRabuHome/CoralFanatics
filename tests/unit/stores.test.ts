import { describe, expect, test } from "vitest";
import { readHours, storeAddress, storeAddressLines, storeHoursLines, storeSummary } from "@/lib/stores";
import { storesJsonLd } from "@/modules/storefront/seo";
import { CHANGI, FOUNDING, YISHUN } from "./outlet-fixtures";

/** How an outlet reads (the founding two, confirmed by the owner on 2 Dec 2026, are rows of the Outlet table now). */
describe("outlet facts", () => {
  test("Changi Road (Hexacube) and Yishun read with their addresses and opening hours", () => {
    expect(storeAddressLines(CHANGI)).toEqual(["160 Changi Road", "#B1-04 Hexacube", "Singapore 419728"]);
    expect(storeAddress(CHANGI)).toBe("160 Changi Road, #B1-04 Hexacube, Singapore 419728");
    expect(storeHoursLines(CHANGI)).toEqual(["Monday to Sunday, 12pm to 8pm"]);
    expect(storeAddress(YISHUN)).toBe("236 Yishun Ring Road, Singapore 760236");
    expect(storeHoursLines(YISHUN)).toEqual(["Monday to Saturday, 12pm to 7pm", "Closed on Sunday"]);
    expect(storeSummary(YISHUN)).toBe("Yishun: 236 Yishun Ring Road, Singapore 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday.");
  });

  test("a day off in the middle splits the runs; no open day at all reads as closed every day", () => {
    const hours = { ...CHANGI.hours };
    delete hours.Wednesday;
    expect(storeHoursLines({ hours })).toEqual(["Monday to Tuesday, 12pm to 8pm", "Thursday to Sunday, 12pm to 8pm", "Closed on Wednesday"]);
    expect(storeHoursLines({ hours: {} })).toEqual(["Closed every day"]);
  });

  test("stored hours are read strictly: unknown days, bad times and a close before the open are dropped", () => {
    expect(readHours(CHANGI.hours)).toEqual(CHANGI.hours);
    expect(
      readHours({
        Monday: { opens: "12:00", closes: "19:00" },
        Tuesday: { opens: "19:00", closes: "12:00" },
        Wednesday: { opens: "9", closes: "17:00" },
        Thursday: { opens: "12:00" },
        Funday: { opens: "12:00", closes: "13:00" },
      }),
    ).toEqual({ Monday: { opens: "12:00", closes: "19:00" } });
    for (const bad of [null, "x", 3, []]) expect(readHours(bad)).toEqual({});
  });
});

describe("the outlets' JSON-LD", () => {
  test("is one Store per outlet with its postal address and opening hours", () => {
    const data = storesJsonLd(FOUNDING);
    expect(data).toHaveLength(2);
    const [changi, yishun] = data;
    expect(changi).toMatchObject({
      "@context": "https://schema.org",
      "@type": "Store",
      "@id": "https://coralfanatics.com.sg/#store-changi-road",
      name: "Coral Fanatics, Changi Road (Hexacube)",
      url: "https://coralfanatics.com.sg/",
      address: {
        "@type": "PostalAddress",
        streetAddress: "160 Changi Road, #B1-04 Hexacube",
        addressLocality: "Singapore",
        postalCode: "419728",
        addressCountry: "SG",
      },
      openingHoursSpecification: [
        {
          "@type": "OpeningHoursSpecification",
          dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((d) => `https://schema.org/${d}`),
          opens: "12:00",
          closes: "20:00",
        },
      ],
    });
    expect(yishun).toMatchObject({
      name: "Coral Fanatics, Yishun",
      address: { streetAddress: "236 Yishun Ring Road", postalCode: "760236" },
      openingHoursSpecification: [
        {
          dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d) => `https://schema.org/${d}`),
          opens: "12:00",
          closes: "19:00",
        },
      ],
    });
    // Unconfirmed facts (the phone) are left out rather than published as placeholders.
    expect(JSON.stringify(data)).not.toMatch(/confirm/i);
  });
});
