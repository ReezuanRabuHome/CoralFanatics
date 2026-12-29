import Link from "next/link";
import { Suspense } from "react";
import { ProductGrid, ProductGridFallback } from "@/components/store/ProductGrid";
import { activeOutlets } from "@/modules/outlets/read";
import { notFound, permanentRedirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { getProduct, listProducts, productSection } from "@/modules/storefront/products";
import { productHref, sectionHref } from "@/modules/storefront/map";
import type { Section } from "@/modules/storefront/types";
import { DescriptionBlocks } from "@/components/store/DescriptionBlocks";
import { parseDescription } from "@/modules/catalog/description";
import { ProductCard, Shelf } from "@/components/store/cards";
import { BuyBox } from "@/components/store/BuyBox";
import { DetailTabs, Gallery } from "@/components/store/pdp";
import { FactsGrid, FulfilmentSummary } from "@/components/store/FactsGrid";
import { SubNav } from "@/components/store/SubNav";
import { WordsIn } from "@/components/motion/Text";
import { JsonLd } from "@/components/store/JsonLd";
import { livestockTermsText } from "@/modules/policies/content";
import { getStoreDetails } from "@/modules/store-details/read";
import { fulfilmentTexts } from "@/modules/store-details/rules";
import { breadcrumbJsonLd, pageMetadata, productDescription, productJsonLd } from "@/modules/storefront/seo";
import type { Metadata } from "next";

export const sectionMeta: Record<Section, { title: string; blurb: string; crumb: string }> = {
  fish: { title: "Marine fish", blurb: "Reef fish from beginner-friendly gobies to tangs.", crumb: "Marine Fish" },
  invertebrates: { title: "Invertebrates", blurb: "Hermit crabs, shrimp, snails and urchins for your clean-up crew.", crumb: "Invertebrates" },
  equipment: { title: "Equipment", blurb: "Skimmers, lighting, pumps, salt and testing.", crumb: "Equipment" },
  additives: { title: "Additives", blurb: "Supplements and care products for stable parameters.", crumb: "Additives" },
};

const siblings: Record<Section, Section[]> = {
  fish: ["fish", "invertebrates"],
  invertebrates: ["fish", "invertebrates"],
  equipment: ["equipment", "additives"],
  additives: ["equipment", "additives"],
};

export function listingMetadata(section: Section): Metadata {
  const meta = sectionMeta[section];
  return pageMetadata({ title: meta.title, description: meta.blurb, path: sectionHref[section] });
}

/** The product page's title, description, canonical address and photo; nothing for a product shoppers can't see. */
export async function productMetadata(section: Section, slug: string): Promise<Metadata> {
  const p = await getProduct(section, slug);
  if (!p) return {};
  // Plain text, about 155 characters: no ** or link marks in search results (productDescription).
  return pageMetadata({ title: p.brand ? `${p.brand} ${p.name}` : p.name, description: productDescription(p), path: productHref(p), photo: p.photo });
}

export async function ProductListingPage({ section }: { section: Section }) {
  const meta = sectionMeta[section];
  const all = await listProducts(section);
  return (
    <div className="bg-surface">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: meta.crumb, path: sectionHref[section] },
          ]),
        ]}
      />
      <div className="container-wide pt-24 pb-24 lg:pt-28">
        <header className="mb-8 lg:mb-10">
          <h1 className="t-section">
            <WordsIn text={meta.title} />
          </h1>
          <p className="t-sub hero-line mt-3 max-w-[46ch] text-fg-2" style={{ "--i": 2 } as React.CSSProperties}>
            {meta.blurb}
          </p>
        </header>
        <div className="mb-6 border-b border-line">
          <SubNav current={sectionHref[section]} items={siblings[section].map((s) => ({ label: sectionMeta[s].crumb, href: sectionHref[s] }))} />
        </div>
        <Suspense fallback={<ProductGridFallback all={all} />}>
          <ProductGrid
            all={all}
            base={sectionHref[section]}
            outlets={(await activeOutlets()).map((o) => ({ slug: o.slug, name: o.shortName }))}
            typeTiles={section === "equipment"}
          />
        </Suspense>
      </div>
    </div>
  );
}

export async function ProductDetailPage({ slug, section }: { slug: string; section: Section }) {
  const p = await getProduct(section, slug);
  if (!p) {
    // A product under the wrong section (moved in the admin, or a typed link) goes to its one address.
    const real = await productSection(slug);
    if (real && real !== section) permanentRedirect(productHref({ section: real, slug }));
    notFound();
  }
  const meta = sectionMeta[section];
  const related = (await listProducts(section)).filter((x) => x.slug !== p.slug);
  const about = parseDescription(p.description);
  const description =
    about.length > 0 ? (
      <div className="space-y-4">
        <DescriptionBlocks blocks={about} />
      </div>
    ) : null;

  // Care the shop has filled in (same labels as the coral page); Reef safe and Temperament are for animals only.
  const careRows = (
    [
      ["Lighting", p.careFacts.lighting],
      ["Flow", p.careFacts.flow],
      ["Placement", p.careFacts.placement],
      ["Care", p.careFacts.care],
      ["Growth", p.careFacts.growth],
      ["Temperament", p.careFacts.temperament],
      ["Reef safe", p.reefSafe === undefined ? undefined : p.reefSafe ? "Yes" : "No"],
    ] as [string, string | undefined][]
  ).filter((r): r is [string, string] => Boolean(r[1]));

  const shop = await getStoreDetails();
  const base = fulfilmentTexts(shop);
  // A pre-order has no day to pick at checkout: the shop arranges it when the item arrives (pre-order design).
  const texts = p.preOrderWait
    ? {
        ...base,
        collection: {
          ...base.collection,
          detail: "Collect from one of our outlets once it arrives: choose which at checkout, and we'll arrange the day with you.",
        },
        deliveryDryGoods: {
          ...base.deliveryDryGoods,
          detail: `${base.deliveryDryGoods.detail.split(". ")[0]}. We'll arrange the day with you when it arrives.`,
        },
      }
    : base;
  const fulfilmentTab = (delivery: string, extra?: string) => ({
    id: "fulfilment",
    label: "Collection and delivery",
    content: (
      <div className="space-y-3">
        <p>{texts.collection.detail}</p>
        <p>{delivery}</p>
        {extra && <p className="text-fg-2">{extra}</p>}
        {extra && (
          <p>
            <Link href="/policies/livestock" className="link">
              Livestock guarantee
            </Link>
          </p>
        )}
      </div>
    ),
  });
  // Sections the shop hasn't filled in are left out rather than shown empty.
  const tabs = p.isLivestock
    ? [
        ...(description ? [{ id: "about", label: "About", content: description }] : []),
        {
          id: "care",
          label: "Care and compatibility",
          content:
            careRows.length > 0 ? (
              <FactsGrid facts={careRows} />
            ) : (
              <p className="text-fg-2">Care, tankmate and feeding notes for {p.name} will be written by the shop.</p>
            ),
        },
        fulfilmentTab(texts.delivery.detail, livestockTermsText(shop)),
      ]
    : [
        ...(description ? [{ id: "desc", label: "Overview", content: description }] : []),
        ...(p.specs.length > 0 ? [{ id: "specs", label: "Tech specs", content: <FactsGrid facts={p.specs} /> }] : []),
        fulfilmentTab(texts.deliveryDryGoods.detail),
      ];

  return (
    <>
      <JsonLd
        data={[
          productJsonLd(p, productHref(p)),
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: meta.crumb, path: sectionHref[section] },
            { name: p.name, path: productHref(p) },
          ]),
        ]}
      />
      <div className="container-wide pt-20 pb-16 lg:pt-24">
        <nav aria-label="Breadcrumb" className="t-small mb-6 flex items-center gap-1 text-fg-2">
          <Link href={sectionHref[section]} className="hover:text-fg hover:underline">
            {meta.crumb}
          </Link>
          <ChevronRight className="size-3.5" aria-hidden />
          <span>{p.subCategory}</span>
        </nav>
        <div className="grid gap-10 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-7">
            <Gallery
              href={productHref(p)}
              tone={p.isLivestock ? "specimen" : "white"}
              note={p.representativePhoto ? "Representative photo" : undefined}
              photos={p.photos}
              labels={p.isLivestock ? [`${p.name}, side profile`, `${p.name}, detail`] : [`${p.name}, front`, `${p.name}, label`, `${p.name}, in use`]}
            />
          </div>
          <div className="lg:col-span-5 lg:pt-4">
            {p.brand && <p className="mb-2 text-[15px] text-fg-2">{p.brand}</p>}
            <h1 className="t-title">
              <WordsIn text={p.name} />
            </h1>
            {p.scientificName && <p className="latin mt-2 text-[19px] text-fg-2">{p.scientificName}</p>}
            {p.highlights.length > 0 && <p className="mt-4 text-[17px] text-fg-2">{p.highlights.join(". ")}.</p>}
            <div className="mt-8">
              <BuyBox p={p} />
            </div>
            <div className="mt-10 rounded-[10px] border border-line bg-surface-2 p-6">
              <FulfilmentSummary livestock={p.isLivestock} texts={texts} />
            </div>
            {p.isLivestock && p.specs.length > 0 && (
              <div className="mt-10">
                <h2 className="mb-3 text-[15px] font-semibold">At a glance</h2>
                <FactsGrid facts={p.specs} />
              </div>
            )}
          </div>
        </div>
        <div className="mt-20 lg:mt-28">
          <DetailTabs tabs={tabs} />
        </div>
      </div>
      {related.length > 0 && (
        <div className="bg-surface">
          <Shelf title="You may also like.">
            {related.map((x) => (
              <li key={x.slug}>
                <ProductCard p={x} />
              </li>
            ))}
          </Shelf>
        </div>
      )}
    </>
  );
}
