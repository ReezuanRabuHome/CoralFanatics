import type { Permission } from "@/modules/auth/permissions";

/** Coral status rules (design §Part 1.6). Pure: the service applies them with conditional updates. */
export type SpecimenStatus = "DRAFT" | "AVAILABLE" | "RESERVED" | "SOLD" | "UNAVAILABLE";
export type UnavailableReason = "HOLD" | "QUARANTINE" | "LOST" | "NOT_FOR_SALE";

export type CoralState = {
  status: SpecimenStatus;
  soldChannel: "ONLINE" | "IN_STORE" | null;
  unavailableReason: UnavailableReason | null;
  firstPublishedAt: Date | null;
  photoCount: number;
};

export type CoralAction = "publish" | "unpublish" | "markSoldInStore" | "markUnavailable" | "makeAvailable" | "undoSale" | "undoLost" | "discard";

export type Transition = { ok: true; to: SpecimenStatus | "DELETED"; permission: Permission } | { ok: false; reason: string };

const refuse = (reason: string): Transition => ({ ok: false, reason });
const allow = (to: SpecimenStatus | "DELETED", permission: Permission): Transition => ({ ok: true, to, permission });

export function nextStatus(s: CoralState, action: CoralAction, ctx: { reason?: UnavailableReason } = {}): Transition {
  // Reserved corals belong to a checkout (Phase 5); nothing here may move them.
  if (s.status === "RESERVED") return refuse("This coral is in a customer's checkout.");
  switch (action) {
    case "publish":
      if (s.status !== "DRAFT") return refuse("Only drafts can be published.");
      if (s.photoCount < 1) return refuse("Add at least one photo before publishing.");
      return allow("AVAILABLE", "catalog.publish");
    case "unpublish":
      return s.status === "AVAILABLE" ? allow("DRAFT", "catalog.publish") : refuse("Only available corals can be unpublished.");
    case "markSoldInStore":
      return s.status === "AVAILABLE" ? allow("SOLD", "livestock.status") : refuse("Only available corals can be marked sold.");
    case "markUnavailable":
      if (!ctx.reason) return refuse("Choose a reason.");
      return s.status === "AVAILABLE" || s.status === "DRAFT"
        ? allow("UNAVAILABLE", "livestock.status")
        : refuse("Only available or draft corals can be marked unavailable.");
    case "makeAvailable":
      if (s.status !== "UNAVAILABLE") return refuse("Only unavailable corals can be made available.");
      if (s.unavailableReason === "LOST") return refuse("A lost coral can only be restored with Undo.");
      // A coral that was never published goes back to draft: only Publish (with its permission and photo check) puts it on sale.
      return allow(s.firstPublishedAt === null ? "DRAFT" : "AVAILABLE", "livestock.status");
    case "undoSale":
      if (s.status !== "SOLD") return refuse("Only sold corals can have their sale undone.");
      if (s.soldChannel !== "IN_STORE") return refuse("Online sales can't be undone here.");
      return allow("AVAILABLE", "livestock.undoSale");
    case "undoLost":
      return s.status === "UNAVAILABLE" && s.unavailableReason === "LOST"
        ? allow(s.firstPublishedAt === null ? "DRAFT" : "AVAILABLE", "livestock.undoSale")
        : refuse("Only lost corals can be restored.");
    case "discard":
      return s.status === "DRAFT" && s.firstPublishedAt === null
        ? allow("DELETED", "catalog.edit")
        : refuse("Only drafts that were never published can be discarded.");
  }
}
