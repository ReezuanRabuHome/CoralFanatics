import type { Metadata } from "next";
import { requirePermission } from "@/modules/auth/session";
import { listInbox } from "@/modules/media/inbox";
import { InboxView } from "./InboxView";

export const metadata: Metadata = { title: "Photo inbox" };

const when = new Intl.DateTimeFormat("en-SG", {
  timeZone: "Asia/Singapore",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** After Save and next: which item was just made (a coral ID, or "product"); anything else shows nothing. */
function savedNote(saved: string | string[] | undefined): string | undefined {
  if (typeof saved !== "string") return undefined;
  if (/^CF-[A-Z]{3}-\d{4,}$/.test(saved)) return `Saved ${saved} as a draft.`;
  return saved === "product" ? "Saved the product as a draft." : undefined;
}

/** The shared Photo inbox (design 2026-12-07): upload many photos now, turn them into corals and products later. */
export default async function InboxPage({ searchParams }: { searchParams: Promise<{ saved?: string | string[] }> }) {
  const actor = await requirePermission("catalog.edit");
  const r = await listInbox(actor);
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[1200px]">
      <InboxView
        photos={r.photos.map((p) => ({
          id: p.id,
          keyBase: p.keyBase,
          fileName: p.fileName,
          addedBy: p.addedBy,
          added: when.format(p.addedAt),
          warning: p.warning,
        }))}
        savedNote={savedNote((await searchParams).saved)}
      />
    </div>
  );
}
