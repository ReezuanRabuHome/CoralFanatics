import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import type { Metadata } from "next";
import { ChevronRight } from "lucide-react";
import { formatPrice } from "@/lib/money";
import { AddToBagButton } from "@/components/store/bag";
import { CopyId, DetailTabs, Gallery } from "@/components/store/pdp";
import { FulfilmentSummary } from "@/components/store/FactsGrid";
import { SpecimenFacts } from "@/components/store/SpecimenFacts";
import { Shelf, SpecimenCard } from "@/components/store/cards";
import { WordsIn } from "@/components/motion/Text";
import { StatusFlip } from "@/components/motion/StatusFlip";
import { policies } from "@/config/placeholders";
import { coralSiblings, getCoral, getCoralType, moreCorals } from "@/modules/storefront/corals";
import { resolveCoralPage } from "@/modules/storefront/coral-page";
import { coralNavLabel, specimenHref } from "@/modules/storefront/map";
import { JsonLd } from "@/components/store/JsonLd";
import { breadcrumbJsonLd, coralDescription, coralJsonLd, pageMetadata } from "@/modules/storefront/seo";
import { DescriptionBlocks } from "@/components/store/DescriptionBlocks";
import { livestockTermsText } from "@/modules/policies/content";
import { getStoreDetails } from "@/modules/store-details/read";
import { fulfilmentTexts } from "@/modules/store-details/rules";

type Params = Promise<{ type: string; species: string; code: string }>;

/** Status changes the moment staff or a checkout change it: read from the database on every visit. */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const s = await getCoral((await params).code);
  return s
    ? pageMetadata({
        title: `${s.species} ${s.code}`,
        description: coralDescription(s),
        path: specimenHref(s),
        photo: s.photo,
      })
    : {};
}

const statusCopy = {
  AVAILABLE: "This exact piece is available.",
  RESERVED: "Someone is checking out with this piece. If they don't complete payment, it becomes available again within 15 minutes.",
  SOLD: "This piece has found a new home.",
  UNAVAILABLE: "This piece is currently unavailable.",
  DRAFT: "",
} as const;

export default async function SpecimenPage({ params }: { params: Params }) {
  const { type, species, code } = await params;
  const page = await resolveCoralPage(type, species, code);
  if (page.kind === "notFound") notFound();
  if (page.kind === "redirect") permanentRedirect(page.href);
  const s = page.coral;
  const [siblings, more, shop] = await Promise.all([coralSiblings(s.code), moreCorals(s.type, s.code), getStoreDetails()]);
  const texts = fulfilmentTexts(shop);
  // Rows the shop hasn't filled in are left out.
  const facts = (
    [
      ["Size", s.sizeNote],
      ["Lighting", s.lighting],
      ["Flow", s.flow],
      ["Placement", s.placement],
      ["Care", s.care],
      ["Growth", s.growth],
    ] as [string, string | null | undefined][]
  ).filter((f): f is [string, string] => Boolean(f[1]));
  const careLine = [
    [
      s.lighting && `${s.lighting} lighting`,
      s.flow && `${s.flow.toLowerCase()} flow`,
      s.placement && `best placed in the ${s.placement.toLowerCase()} part of the reef`,
    ]
      .filter(Boolean)
      .join(", "),
    s.care && `Suited to ${s.care.toLowerCase()} reef keepers`,
  ]
    .filter(Boolean)
    .map((part) => `${part}. `)
    .join("");
  const canBuy = s.status === "AVAILABLE";
  // A coral in a hidden coral type still opens by direct link, but the type's own page is a 404: its crumb is plain text.
  const typeListed = (await getCoralType(s.type)) !== null;
  const typeCrumb = coralNavLabel(s.typeLabel);

  return (
    <>
      <JsonLd
        data={[
          coralJsonLd(s, specimenHref(s)),
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            ...(typeListed ? [{ name: typeCrumb, path: `/corals/${s.type}` }] : []),
            { name: s.species, path: specimenHref(s) },
          ]),
        ]}
      />
      <div className="container-wide pt-20 pb-16 lg:pt-24">
        <nav aria-label="Breadcrumb" className="t-small mb-6 flex items-center gap-1 text-fg-2">
          {typeListed ? (
            <Link href={`/corals/${s.type}`} className="hover:text-fg hover:underline">
              {typeCrumb}
            </Link>
          ) : (
            <span>{typeCrumb}</span>
          )}
          <ChevronRight className="size-3.5" aria-hidden />
          <span>{s.subType}</span>
        </nav>

        <div className="grid gap-10 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-7">
            <Gallery
              href={specimenHref(s)}
              tone="specimen"
              note="Actual specimen"
              photos={s.photos}
              labels={[`${s.code}, top-down at the photo station`, `${s.code}, angled side view`, `${s.code}, with scale reference`]}
            />
          </div>

          <div className="lg:col-span-5 lg:pt-4">
            {s.listedDaysAgo <= 1 && (
              <p className="mb-2 flex items-center gap-1.5 text-[13px] font-medium text-fg">
                <span aria-hidden data-new-dot className="size-1.5 rounded-full bg-gold shadow-[0_0_8px_var(--color-gold)]" />
                New
              </p>
            )}
            <h1 className="t-title">
              <WordsIn text={s.species} />
            </h1>
            <p className="latin mt-2 text-[19px] text-fg-2">{s.scientificName}</p>
            <div className="mt-2">
              <CopyId id={s.code} />
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2">
              <p className="tabular text-[28px] font-semibold tracking-[-0.02em]">{formatPrice(s.priceCents)}</p>
              <StatusFlip status={s.status} live />
            </div>
            <p className="t-small mt-1 text-fg-2">One of a kind. {statusCopy[s.status]}</p>
            {s.status !== "SOLD" && (
              <p className="t-small mt-1 text-fg-2" data-outlet="">
                At {s.outlet}
              </p>
            )}
            <p className="t-small mt-1 text-fg-3">{policies.priceNote}</p>

            <div className="mt-8">
              {canBuy ? (
                <AddToBagButton line={{ kind: "specimen", code: s.code }} className="btn btn-primary btn-lg w-full" />
              ) : siblings.length ? (
                <a href="#siblings" className="btn btn-quiet btn-lg w-full">
                  See other {s.species} pieces
                </a>
              ) : (
                <button className="btn btn-primary btn-lg w-full" disabled>
                  Not available
                </button>
              )}
            </div>

            <div className="mt-10 rounded-[10px] border border-line bg-surface-2 p-6">
              <FulfilmentSummary livestock texts={texts} />
            </div>

            <div className="mt-10">
              <h2 className="eyebrow mb-3">This specimen</h2>
              <SpecimenFacts facts={facts} />
            </div>
            <p className="t-small mt-4 text-fg-2">Photographed under reef lighting. Colours vary with your lighting and display.</p>
          </div>
        </div>

        <div className="mt-20 lg:mt-28">
          <DetailTabs
            tabs={[
              {
                id: "about",
                label: "About this coral",
                content: (
                  <div className="space-y-4">
                    {s.notes && <p>{s.notes}</p>}
                    {s.description?.length ? (
                      <DescriptionBlocks blocks={s.description} />
                    ) : (
                      <p className="text-fg-2">
                        The species description for {s.species} will be written by the shop and shared by every piece of this species.
                      </p>
                    )}
                  </div>
                ),
              },
              {
                id: "care",
                label: "Care",
                content: (
                  <p>
                    {careLine}
                    <span className="text-fg-2">Water parameters will be added if provided by the shop.</span>
                  </p>
                ),
              },
              {
                id: "fulfilment",
                label: "Collection and delivery",
                content: (
                  <div className="space-y-3">
                    <p>{texts.collection.detail}</p>
                    <p>{texts.delivery.detail}</p>
                    <p className="text-fg-2">{livestockTermsText(shop)}</p>
                    <p>
                      <Link href="/policies/livestock" className="link">
                        Livestock guarantee
                      </Link>
                    </p>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>

      {siblings.length > 0 && (
        <div id="siblings" className="scroll-mt-12 border-t border-line bg-surface">
          <Shelf title={`More ${s.species}.`} tagline="Other pieces of the same coral.">
            {siblings.map((x) => (
              <li key={x.code}>
                <SpecimenCard s={x} />
              </li>
            ))}
          </Shelf>
        </div>
      )}
      {more.length > 0 && (
        <div className="border-t border-line bg-surface">
          <Shelf title={`More ${s.typeLabel}.`} tagline="You may also like.">
            {more.map((x) => (
              <li key={x.code}>
                <SpecimenCard s={x} />
              </li>
            ))}
          </Shelf>
        </div>
      )}

      {/* Mobile purchase bar */}
      {canBuy && (
        <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-4 border-t border-line bg-surface/85 px-5 py-3 backdrop-blur-xl lg:hidden">
          <p className="tabular text-[17px] font-semibold">{formatPrice(s.priceCents)}</p>
          <div className="ml-auto w-1/2">
            <AddToBagButton line={{ kind: "specimen", code: s.code }} className="btn btn-primary w-full" />
          </div>
        </div>
      )}
    </>
  );
}
