import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { can } from "@/modules/auth/permissions";
import { getStaffToggles, requirePermission } from "@/modules/auth/session";
import { getCoral } from "@/modules/livestock/service";
import { nextStatus, type CoralAction } from "@/modules/livestock/transitions";
import { CoralDetail } from "./CoralDetail";

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  return { title: (await params).code };
}

const ACTIONS: CoralAction[] = ["publish", "unpublish", "markSoldInStore", "markUnavailable", "makeAvailable", "undoSale", "undoLost", "discard"];

export default async function CoralPage({ params }: { params: Promise<{ code: string }> }) {
  const actor = await requirePermission("livestock.status");
  const r = await getCoral(actor, (await params).code);
  if (!r.ok) notFound();
  const c = r.coral;
  const toggles = await getStaffToggles();
  const state = {
    status: c.status,
    soldChannel: c.soldChannel,
    unavailableReason: c.unavailableReason,
    firstPublishedAt: c.firstPublishedAt,
    photoCount: c.images.length,
  };
  // Offer only what both the status rules and this person's permissions allow (the server checks again).
  const allowed = Object.fromEntries(
    ACTIONS.map((a) => {
      const t = nextStatus(state, a, { reason: "HOLD" });
      const okPhotos = a === "publish" && !t.ok && t.reason.startsWith("Add at least one photo");
      return [a, (t.ok && can(actor, t.permission, toggles)) || (okPhotos && can(actor, "catalog.publish", toggles))];
    }),
  ) as Record<CoralAction, boolean>;
  const canPrice = can(actor, "catalog.price", toggles);
  // A first publish puts the price on the shop: only for someone who can change prices (the server checks again).
  const ownerPublishes = c.firstPublishedAt === null && !canPrice && allowed.publish;
  if (ownerPublishes) allowed.publish = false;
  const editable = ["DRAFT", "AVAILABLE", "UNAVAILABLE"].includes(c.status) && can(actor, "catalog.edit", toggles);
  return (
    <CoralDetail
      coral={c}
      allowed={allowed}
      editable={editable}
      canEditPrice={editable && (c.firstPublishedAt === null || canPrice)}
      canSetSalePrice={canPrice}
      ownerPublishes={ownerPublishes}
    />
  );
}
