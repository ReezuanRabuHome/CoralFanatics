import { DETAILS_REMOVED, STATE_LABEL, type MemberState } from "@/modules/memberships/rules";

/** A `YYYY-MM-DD` day as the admin writes it: `7 Dec 2027`. */
export const memberDay = (day: string) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

export const STATE_TONE: Record<MemberState, "success" | "warning" | "neutral" | "info"> = {
  NOT_STARTED: "info",
  ACTIVE: "success",
  ENDING_SOON: "warning",
  ENDED: "neutral",
};

export { DETAILS_REMOVED, STATE_LABEL };
