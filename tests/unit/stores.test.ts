import { describe, expect, test } from "vitest";
import { fulfilment, stores } from "@/config/placeholders";
import { storeAddress, storeAddressLines, storeHoursLines, storeSummary } from "@/lib/stores";
import { storesJsonLd } from "@/modules/storefront/seo";

/** The shop's two stores, confirmed by the owner on 2 Dec 2026. */
describe("the stores", () => {
  test("are Changi Road (Hexacube) and Yishun, with their addresses and opening hours", () => {
    expect(stores.map((s) => s.name)).toEqual(["Changi Road (Hexacube)", "Yishun"]);
    const [changi, yishun] = stores;
    expect(storeAddressLines(changi!)).toEqual(["160 Changi Road", "#B1-04 Hexacube", "Singapore 419728"]);
    expect(storeAddress(changi!)).toBe("160 Changi Road, #B1-04 Hexacube, Singapore 419728");
    expect(storeHoursLines(changi!)).toEqual(["Monday to Sunday, 12pm to 8pm"]);
    expect(storeAddress(yishun!)).toBe("236 Yishun Ring Road, Singapore 760236");
    expect(storeHoursLines(yishun!)).toEqual(["Monday to Saturday, 12pm to 7pm", "Closed on Sunday"]);
    expect(storeSummary(yishun!)).toBe("Yishun: 236 Yishun Ring Road, Singapore 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday.");
  });

  test("are confirmed facts: no 'to be confirmed' in their addresses or hours", () => {
    for (const s of stores) {
      expect([...storeAddressLines(s), ...storeHoursLines(s)].join(" ")).not.toMatch(/confirm/i);
    }
  });

  test("collection names no store yet: which one is still to be confirmed", () => {
    expect(fulfilment.collection.detail).toMatch(/to be confirmed/);
    for (const s of stores) expect(fulfilment.collection.detail).not.toContain(s.addressLines[0]!);
  });
});

describe("the stores' JSON-LD", () => {
  test("is one Store per branch with its postal address and opening hours", () => {
    const data = storesJsonLd();
    expect(data).toHaveLength(2);
    const [changi, yishun] = data;
    expect(changi).toMatchObject({
      "@context": "https://schema.org",
      "@type": "Store",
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
