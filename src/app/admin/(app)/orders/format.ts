import type { OrderDetail } from "@/modules/orders/read";

/** Dates, times and addresses on the order screens (Singapore time). */

const SG = "Asia/Singapore";

/** "1 Dec, 14:22" */
export const placedAt = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: SG }).format(new Date(d));

/** "1 Dec 2026, 14:22" */
export const placedAtLong = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: SG,
  }).format(new Date(d));

/** A Singapore day (YYYY-MM-DD) as "Tue 1 Dec". */
export const dayText = (day: string) =>
  new Intl.DateTimeFormat("en-SG", { weekday: "short", day: "numeric", month: "short", timeZone: SG }).format(new Date(`${day}T00:00:00+08:00`));

/** "Tue 1 Dec, 12:00 – 16:00", or "Not scheduled". */
export const scheduledText = (day: string | null, window: string | null) => (day ? `${dayText(day)}${window ? `, ${window}` : ""}` : "Not scheduled");

/** A delivery address as lines: recipient, street, unit and building, postcode, phone. */
export function addressLines(d: NonNullable<OrderDetail["delivery"]>): string[] {
  return [
    d.recipient ?? "",
    [d.block, d.street].filter(Boolean).join(" "),
    [d.unit, d.building].filter(Boolean).join(" "),
    d.postalCode ? `Singapore ${d.postalCode}` : "",
    d.phone ?? "",
  ].filter(Boolean);
}
