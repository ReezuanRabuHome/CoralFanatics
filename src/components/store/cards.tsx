import Link from "next/link";
import { MediaPhoto } from "@/components/MediaPhoto";
import { Photo } from "@/components/Photo";
import { IdDecode } from "@/components/motion/IdDecode";
import { fromPrice, productHref, specimenHref, totalStock } from "@/modules/storefront/map";
import { StorePhoto } from "@/components/store/StorePhoto";
import type { PhotoRef, ProductView, SpecimenView } from "@/modules/storefront/types";
import { formatPriceShort } from "@/lib/money";

/**
 * Store cards: photo first, three lines of text, nothing else.
 * Availability is only mentioned when it changes what the customer can do.
 * The "fluoro" treatment (motion 3) adds a glow behind the card on hover/focus;
 * the glow is a sibling of the card body so it can sit outside the card's edges.
 */

function Availability({ text }: { text: string | null }) {
  return text ? <p className="t-small mt-1 text-fg-2">{text}</p> : null;
}

function NewLabel() {
  return (
    <p className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-fg">
      <span aria-hidden data-new-dot className="size-1.5 rounded-full bg-gold shadow-[0_0_8px_var(--color-gold)]" />
      New
    </p>
  );
}

const titleClass = "font-heading text-[19px] leading-tight font-medium tracking-[-0.01em]";

/**
 * What a coral card needs. The database view fits; so does the sample coral the home page, search and new
 * arrivals still read until they move to the database (its photo is a file path, not a photo reference).
 */
export type CardSpecimen = Pick<SpecimenView, "code" | "speciesSlug" | "species" | "type" | "priceCents" | "status" | "listedDaysAgo"> & {
  photo?: PhotoRef | string;
};

export function SpecimenCard({ s, className = "", tabIndex }: { s: CardSpecimen; className?: string; tabIndex?: number }) {
  const sold = s.status === "SOLD";
  const note = s.status === "RESERVED" ? "Reserved in checkout" : sold ? "Sold" : null;
  return (
    <Link href={specimenHref(s)} tabIndex={tabIndex} className={`card fluoro group block ${className}`}>
      <span aria-hidden className="fluoro-glow" />
      <div className="fluoro-body">
        <div className={`overflow-hidden ${sold ? "opacity-50" : ""}`}>
          {typeof s.photo === "object" ? (
            <MediaPhoto
              photo={s.photo}
              alt={`${s.species}, specimen ${s.code}`}
              sizes="(min-width: 1024px) 24vw, (min-width: 640px) 40vw, 72vw"
              imgClassName="fluoro-photo"
            />
          ) : (
            <Photo
              src={s.photo}
              alt={`${s.species}, specimen ${s.code}`}
              sizes="(min-width: 1024px) 24vw, (min-width: 640px) 40vw, 72vw"
              imgClassName="fluoro-photo"
            />
          )}
        </div>
        <div className="px-4 pt-4 pb-5">
          {s.listedDaysAgo <= 1 && !sold && <NewLabel />}
          <h3 className={titleClass}>{s.species}</h3>
          <p className="mt-1 text-fg-2">
            <IdDecode code={s.code} />
          </p>
          <p className="tabular mt-3 text-[17px]">{formatPriceShort(s.priceCents)}</p>
          <Availability text={note} />
        </div>
      </div>
    </Link>
  );
}

/**
 * What a product card needs. The database view fits; so does the sample product the home page, search and new
 * arrivals still read (its photo is a file path, and its low-stock number is for the whole product).
 */
export type CardProduct = Pick<ProductView, "slug" | "name" | "section" | "isLivestock" | "brand" | "scientificName"> & {
  variants: { priceCents: number; stock: number; lowStockThreshold?: number }[];
  lowStockThreshold?: number;
  photo?: PhotoRef | string;
};

export function ProductCard({ p, className = "" }: { p: CardProduct; className?: string }) {
  const stock = totalStock(p);
  const multi = p.variants.length > 1;
  // "Only N left" when what is left is at or below the low-stock number (a size's own, or the product's); none set means never.
  const low = p.lowStockThreshold ?? Math.max(0, ...p.variants.map((v) => v.lowStockThreshold ?? 0));
  const note = stock <= 0 ? "Sold out" : low > 0 && stock <= low ? `Only ${stock} left` : null;
  return (
    <Link href={productHref(p)} className={`card fluoro group block ${className}`}>
      <span aria-hidden className="fluoro-glow" />
      <div className="fluoro-body">
        {/* Dry-goods photos are white-background product shots: they sit on a white panel, untouched. */}
        <div className={`overflow-hidden ${p.isLivestock ? "" : "bg-white p-4"}`}>
          <StorePhoto
            photo={p.photo}
            alt={p.isLivestock ? `${p.name}, representative photo` : `${p.brand ? p.brand + " " : ""}${p.name}`}
            tone={p.isLivestock ? "specimen" : "white"}
            sizes="(min-width: 1024px) 24vw, (min-width: 640px) 40vw, 72vw"
            className={p.isLivestock ? "" : "!bg-white"}
            imgClassName={`fluoro-photo ${p.isLivestock ? "" : "!object-contain bg-white"}`}
          />
        </div>
        <div className="px-4 pt-4 pb-5">
          {p.brand && <p className="eyebrow mb-1">{p.brand}</p>}
          <h3 className={titleClass}>{p.name}</h3>
          {p.scientificName && <p className="latin t-small mt-0.5 text-fg-2">{p.scientificName}</p>}
          <p className="tabular mt-3 text-[17px]">
            {multi ? "From " : ""}
            {formatPriceShort(fromPrice(p))}
          </p>
          <Availability text={note} />
        </div>
      </div>
    </Link>
  );
}

export { Shelf } from "@/components/store/Shelf";
