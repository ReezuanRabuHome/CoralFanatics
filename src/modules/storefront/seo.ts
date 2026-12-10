/**
 * What search engines and link previews are told about the shop (Phase 4 spec, decision 15): canonical
 * addresses, Open Graph, JSON-LD and robots. Pure functions with no database access, so they are
 * unit-tested directly. Addresses are built from `siteUrl` (src/config/placeholders.ts).
 */
import type { Metadata, MetadataRoute } from "next";
import { siteUrl } from "@/config/placeholders";
import { plainDescription } from "@/modules/catalog/description";
import { DAYS, type OutletFacts } from "@/lib/stores";
import { mediaUrl, photoWidths } from "@/modules/media/widths";
import type { PhotoRef, ProductView, SpecimenStatus, SpecimenView } from "./types";

/** The full address of a path on the shop. */
export const absoluteUrl = (path: string) => `${siteUrl.replace(/\/+$/, "")}${path}`;

/** The photo link previews show: the largest size up to 1600 px wide, as a full address. */
export function openGraphImage(photo: PhotoRef | undefined): string | undefined {
  const size = openGraphSize(photo);
  return photo && size ? absoluteUrl(mediaUrl(photo.keyBase, size.width, "jpg")) : undefined;
}

/** The size of the copy `openGraphImage` points to: the chosen width, with the height scaled to match. */
export function openGraphSize(photo: PhotoRef | undefined): { width: number; height: number } | undefined {
  if (!photo) return undefined;
  const widths = photoWidths(photo.width);
  const width = [...widths].reverse().find((w) => w <= 1600) ?? widths[0]!;
  return { width, height: Math.round((photo.height * width) / photo.width) };
}

/** About what search results show before they cut a description off. */
export const META_DESCRIPTION_MAX = 155;

/**
 * A description as search results and link previews should get it: plain text (no `**`, links reduced to their text,
 * whitespace collapsed; `plainDescription`), and at most `max` characters, cut at a word boundary with "…".
 */
export function metaDescription(text: string, max = META_DESCRIPTION_MAX): string {
  const plain = plainDescription(text);
  if (plain.length <= max) return plain;
  const room = plain.slice(0, max - 1);
  const space = room.lastIndexOf(" ");
  // One very long word: cut it rather than leave the description long.
  const cut = space > max / 2 ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/** A product page's description: "Brand Name. " and its own description, else a plain line about the shop. */
export function productDescription(p: Pick<ProductView, "brand" | "name" | "description">): string {
  const about = plainDescription(p.description);
  return metaDescription(`${p.brand ? `${p.brand} ${p.name}` : p.name}. ${about || "Sold by Coral Fanatics, Singapore."}`);
}

const DEFAULT_TITLE = "Coral Fanatics · Corals, marine life and reef essentials in Singapore";

/** Title, description (as plain text, `metaDescription`), canonical address and Open Graph for a shop page. */
export function pageMetadata(o: { title?: string; description: string; path: string; photo?: PhotoRef }): Metadata {
  const description = metaDescription(o.description);
  const image = openGraphImage(o.photo);
  const size = openGraphSize(o.photo);
  return {
    ...(o.title ? { title: o.title } : {}),
    description,
    alternates: { canonical: absoluteUrl(o.path) },
    openGraph: {
      title: o.title ?? DEFAULT_TITLE,
      description,
      url: absoluteUrl(o.path),
      siteName: "Coral Fanatics",
      locale: "en_SG",
      type: "website",
      ...(image ? { images: [{ url: image, width: size!.width, height: size!.height, alt: o.photo!.alt }] } : {}),
    },
  };
}

// ── JSON-LD ──

/** Money in a structured-data price: integer cents as a decimal string, "85.00". */
export const decimalPrice = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

/**
 * JSON for a <script type="application/ld+json">. `<` is written as <, so a name containing
 * "</script>" can't end the script early. The result is still the same JSON.
 */
export const jsonLdString = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");

const availabilityOf = (status: SpecimenStatus) =>
  status === "AVAILABLE" ? "https://schema.org/InStock" : status === "RESERVED" ? "https://schema.org/OutOfStock" : "https://schema.org/SoldOut";

/** "Name (Scientific name). Unique specimen CF-…." with the brackets left out when there is no scientific name. */
export function coralDescription(c: Pick<SpecimenView, "species" | "scientificName" | "code">): string {
  const latin = c.scientificName.trim();
  return `${c.species}${latin ? ` (${latin})` : ""}. Unique specimen ${c.code}.`;
}

/** Product with one Offer for a unique coral. AVAILABLE is InStock, RESERVED is OutOfStock, SOLD is SoldOut. */
export function coralJsonLd(c: SpecimenView, path: string) {
  const images = c.photos.map((p) => openGraphImage(p)).filter(Boolean);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: c.species,
    sku: c.code,
    description: coralDescription(c),
    ...(images.length ? { image: images } : {}),
    offers: {
      "@type": "Offer",
      url: absoluteUrl(path),
      priceCurrency: "SGD",
      price: decimalPrice(c.priceCents),
      availability: availabilityOf(c.status),
      itemCondition: "https://schema.org/NewCondition",
    },
  };
}

/** Product with an Offer for each size: InStock when the size has stock, otherwise OutOfStock. */
export function productJsonLd(p: ProductView, path: string) {
  const images = p.photos.map((x) => openGraphImage(x)).filter(Boolean);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    ...(p.brand ? { brand: { "@type": "Brand", name: p.brand } } : {}),
    ...(plainDescription(p.description) ? { description: metaDescription(p.description) } : {}),
    ...(images.length ? { image: images } : {}),
    offers: p.variants.map((v) => ({
      "@type": "Offer",
      name: v.name,
      url: absoluteUrl(path),
      priceCurrency: "SGD",
      price: decimalPrice(v.priceCents),
      availability: v.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      itemCondition: "https://schema.org/NewCondition",
    })),
  };
}

/**
 * One Store per branch (Store is a kind of LocalBusiness), with its postal address and opening hours: days with the
 * same hours share one OpeningHoursSpecification. The phone and email are added only when given: the caller passes
 * only values the Owner saved in Store details, so a "to be confirmed" default is never published.
 */
export function storesJsonLd(outlets: readonly (OutletFacts & { slug: string })[], contact: { telephone?: string; email?: string } = {}) {
  return outlets.map((s) => {
    const specs = new Map<string, string[]>();
    for (const d of DAYS) {
      const h = s.hours[d];
      if (!h) continue;
      const key = `${h.opens}-${h.closes}`;
      specs.set(key, [...(specs.get(key) ?? []), `https://schema.org/${d}`]);
    }
    return {
      "@context": "https://schema.org",
      "@type": "Store",
      "@id": absoluteUrl(`/#store-${s.slug}`),
      name: `Coral Fanatics, ${s.name}`,
      url: absoluteUrl("/"),
      address: {
        "@type": "PostalAddress",
        streetAddress: s.addressLines.join(", "),
        addressLocality: "Singapore",
        postalCode: s.postalCode,
        addressCountry: "SG",
      },
      ...(contact.telephone ? { telephone: contact.telephone } : {}),
      ...(contact.email ? { email: contact.email } : {}),
      openingHoursSpecification: [...specs].map(([key, dayOfWeek]) => {
        const [opens, closes] = key.split("-");
        return { "@type": "OpeningHoursSpecification", dayOfWeek, opens, closes };
      }),
    };
  });
}

/** Breadcrumb trail, first to last; each item is a name and a path on the shop. */
export function breadcrumbJsonLd(items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: absoluteUrl(it.path) })),
  };
}

// ── Robots ──

/** robots.txt: everything is off limits until launch (SITE_INDEXABLE=true), and the sitemap is named once it is on. */
export function robotsFor(indexable: boolean): MetadataRoute.Robots {
  return indexable
    ? { rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/api", "/checkout", "/order-lookup"] }], sitemap: absoluteUrl("/sitemap.xml") }
    : { rules: [{ userAgent: "*", disallow: "/" }] };
}

/** The layout's robots metadata. */
export const robotsMetadata = (indexable: boolean): NonNullable<Metadata["robots"]> =>
  indexable ? { index: true, follow: true } : { index: false, follow: false };
