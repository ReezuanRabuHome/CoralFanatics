import Link from "next/link";
import { MediaPhoto } from "@/components/MediaPhoto";
import { IdDecode } from "@/components/motion/IdDecode";
import { fromPrice, productHref, specimenHref, stockAtText, totalStock } from "@/modules/storefront/map";
import { StorePhoto } from "@/components/store/StorePhoto";
import { CardSecondPhoto } from "@/components/store/CardSecondPhoto";
import { QuickAdd } from "@/components/store/bag";
import { CardPhotoTransition } from "@/components/store/PhotoTransition";
import type { ProductView, SpecimenView } from "@/modules/storefront/types";
import { formatPriceShort } from "@/lib/money";

/**
 * Store cards: photo first, three lines of text, nothing else. The price is the last line (beside the quick add button).
 * Availability is only mentioned when it changes what the customer can do.
 * The "fluoro" treatment (motion 3) adds a glow behind the card on hover/focus;
 * the glow is a sibling of the card body so it can sit outside the card's edges.
 *
 * Livelier look, part D: the card is a [data-card] box holding the link and, beside it (never inside), the quick add
 * button. The box lifts and glows on hover, keyboard focus (of the link or the button) and, on touch screens, when it
 * is the card nearest the middle of the screen in a CardGrid (data-centred). With a second photo, the card crossfades
 * to it then. CSS in globals.css ("Card focus").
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

const CARD_SIZES = "(min-width: 1024px) 24vw, (min-width: 640px) 40vw, 72vw";
/**
 * The price is the card's last line, so the quick add button sits beside it at the bottom right and only the price line
 * keeps room for it: the lines above (the outlet, stock notes) use the card's full width (part E: on a phone,
 * "At Changi Road" fits on one line). The button (2.5rem) is centred on the price line (25.5px tall, 20px above the
 * card's bottom edge).
 */
const QUICK_ROOM = "pr-12";
const quickClass = "absolute right-3 bottom-[13px] z-[2]";
/** mt-auto: in a row of cards stretched to one height, the price sits on the bottom line, beside the button. */
const priceClass = "tabular mt-auto pt-3 text-[17px] leading-[1.5]";
/** The text under the photo fills the rest of the card, as a column, so the price line can sit at its bottom. */
const textClass = "flex flex-1 flex-col px-4 pt-4 pb-5";

const titleClass = "font-heading text-[19px] leading-tight font-medium tracking-[-0.01em]";

/** What a coral card needs from the shop's view of a coral. */
export type CardSpecimen = Pick<
  SpecimenView,
  "code" | "speciesSlug" | "species" | "type" | "priceCents" | "status" | "listedDaysAgo" | "photo" | "photos" | "outlet"
>;

/**
 * `quickAdd` (default on) offers the quick add button when the coral is on sale; `tabIndex` -1 (the rail's copies)
 * leaves it out, as there is nothing to focus.
 */
export function SpecimenCard({ s, className = "", tabIndex, quickAdd = true }: { s: CardSpecimen; className?: string; tabIndex?: number; quickAdd?: boolean }) {
  const sold = s.status === "SOLD";
  const note = s.status === "RESERVED" ? "Reserved in checkout" : sold ? "Sold" : null;
  const quick = quickAdd && tabIndex === undefined && s.status === "AVAILABLE";
  const second = s.photos[1];
  const href = specimenHref(s);
  return (
    <div data-card="" className={`relative ${className}`}>
      <Link href={href} tabIndex={tabIndex} className="card fluoro group block h-full">
        <span aria-hidden className="fluoro-glow" />
        <div className="fluoro-body flex flex-col">
          {/* Part H: this frame grows into the item page's photo when the card is clicked (PhotoTransition.tsx). */}
          <CardPhotoTransition href={href} className={`relative overflow-hidden ${sold ? "opacity-50" : ""}`}>
            <MediaPhoto photo={s.photo} alt={`${s.species}, specimen ${s.code}`} sizes={CARD_SIZES} imgClassName="fluoro-photo" />
            {second && <CardSecondPhoto photo={second} sizes={CARD_SIZES} imgClassName="fluoro-photo" />}
          </CardPhotoTransition>
          <div className={textClass}>
            {s.listedDaysAgo <= 1 && !sold && <NewLabel />}
            <h3 className={titleClass}>{s.species}</h3>
            <p className="mt-1 text-fg-2">
              <IdDecode code={s.code} />
            </p>
            {!sold && (
              <p className="t-small mt-1 text-fg-2" data-outlet="">
                At {s.outlet}
              </p>
            )}
            <Availability text={note} />
            <p className={`${priceClass} ${quick ? QUICK_ROOM : ""}`}>{formatPriceShort(s.priceCents)}</p>
          </div>
        </div>
      </Link>
      {quick && <QuickAdd line={{ kind: "specimen", code: s.code }} name={`${s.species} ${s.code}`} className={quickClass} />}
    </div>
  );
}

/** What a product card needs from the shop's view of a product. */
export type CardProduct = Pick<
  ProductView,
  "slug" | "name" | "section" | "isLivestock" | "brand" | "scientificName" | "variants" | "photo" | "photos" | "stockAt" | "preOrderWait"
>;

/** `quickAdd` (default on) offers the quick add button when the product has exactly one size and it is in stock. */
export function ProductCard({ p, className = "", quickAdd = true }: { p: CardProduct; className?: string; quickAdd?: boolean }) {
  const stock = totalStock(p);
  const multi = p.variants.length > 1;
  // "Only N left" when what is left is at or below the low-stock number of a size; none set means never.
  const low = Math.max(0, ...p.variants.map((v) => v.lowStockThreshold));
  const note = p.preOrderWait ? `Pre-order, ${p.preOrderWait}` : stock <= 0 ? "Sold out" : low > 0 && stock <= low ? `Only ${stock} left` : null;
  // Quick add only when there is no size to choose: exactly one size, in stock.
  const only = p.variants.length === 1 && p.variants[0]!.stock > 0 ? p.variants[0]! : null;
  const quick = quickAdd && only !== null;
  const second = p.photos[1];
  const href = productHref(p);
  const photo = {
    tone: p.isLivestock ? ("specimen" as const) : ("white" as const),
    sizes: CARD_SIZES,
    className: p.isLivestock ? "" : "!bg-white",
    imgClassName: `fluoro-photo ${p.isLivestock ? "" : "!object-contain bg-white"}`,
  };
  return (
    <div data-card="" className={`relative ${className}`}>
      <Link href={href} className="card fluoro group block h-full">
        <span aria-hidden className="fluoro-glow" />
        <div className="fluoro-body flex flex-col">
          {/* Dry-goods photos are white-background product shots: they sit on a white panel, untouched. */}
          <CardPhotoTransition href={href} className={`overflow-hidden ${p.isLivestock ? "" : "bg-white p-4"}`}>
            <div className="relative">
              <StorePhoto photo={p.photo} alt={p.isLivestock ? `${p.name}, representative photo` : `${p.brand ? p.brand + " " : ""}${p.name}`} {...photo} />
              {second && <CardSecondPhoto photo={second} {...photo} />}
            </div>
          </CardPhotoTransition>
          <div className={textClass}>
            {p.brand && <p className="eyebrow mb-1">{p.brand}</p>}
            <h3 className={titleClass}>{p.name}</h3>
            {p.scientificName && <p className="latin t-small mt-0.5 text-fg-2">{p.scientificName}</p>}
            <Availability text={stock > 0 ? stockAtText(p.stockAt) : null} />
            <Availability text={note} />
            <p className={`${priceClass} ${quick ? QUICK_ROOM : ""}`}>
              {multi ? "From " : ""}
              {formatPriceShort(fromPrice(p))}
            </p>
          </div>
        </div>
      </Link>
      {only && quick && <QuickAdd line={{ kind: "variant", variantId: only.id, qty: 1 }} name={p.name} className={quickClass} />}
    </div>
  );
}

export { Shelf } from "@/components/store/Shelf";
