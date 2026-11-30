import Link from "next/link";
import { PhotoPlaceholder } from "@/components/PhotoPlaceholder";
import { SpecimenStatusPill } from "@/components/StatusBadge";
import { formatPrice } from "@/lib/money";
import type { CoralListItem } from "@/modules/livestock/service";

export const mediaUrl = (keyBase: string, width: 400 | 600 | 1000 | 1600 = 400) => `/api/media/${keyBase}/${width}.webp`;

/** One coral on the livestock board: main photo, ID, species, price and status. */
export function CoralCard({ c }: { c: CoralListItem }) {
  return (
    <Link href={`/admin/livestock/${c.code}`} className="block overflow-hidden rounded-[10px] border border-line bg-surface-2 hover:border-field">
      <div className="aspect-square bg-[#06090b]">
        {c.primaryImageKey ? (
          // eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route
          <img src={mediaUrl(c.primaryImageKey)} alt={`${c.species} ${c.code}`} className="size-full object-cover" loading="lazy" />
        ) : (
          <PhotoPlaceholder label={c.code} tone="specimen" compact rounded={false} />
        )}
      </div>
      <div className="space-y-1 p-3">
        <p className="t-id text-[12px] text-fg">{c.code}</p>
        <p className="truncate text-[14px] font-semibold">{c.species}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="tabular text-[14px]">{formatPrice(c.priceCents)}</span>
          <SpecimenStatusPill status={c.status} variant="admin" />
        </div>
        {c.reservedBy && <p className="text-[12px] text-[#f5c46a]">In checkout {c.reservedBy}</p>}
      </div>
    </Link>
  );
}
