import { DAYS, type OpeningHours } from "@/lib/stores";

const everyDay = (days: readonly string[], opens: string, closes: string) => Object.fromEntries(days.map((d) => [d, { opens, closes }])) as OpeningHours;

/** The founding outlets as the outlets migration creates them (confirmed by the owner on 2 Dec 2026). */
export const CHANGI = {
  id: "outlet_changi_road",
  slug: "changi-road",
  name: "Changi Road (Hexacube)",
  shortName: "Changi Road",
  addressLines: ["160 Changi Road", "#B1-04 Hexacube"],
  postalCode: "419728",
  hours: everyDay(DAYS, "12:00", "20:00"),
  sortOrder: 0,
  active: true,
};
export const YISHUN = {
  id: "outlet_yishun",
  slug: "yishun",
  name: "Yishun",
  shortName: "Yishun",
  addressLines: ["236 Yishun Ring Road"],
  postalCode: "760236",
  hours: everyDay(DAYS.slice(0, 6), "12:00", "19:00"),
  sortOrder: 1,
  active: true,
};
export const FOUNDING = [CHANGI, YISHUN];
