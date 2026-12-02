import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { CoralListing } from "@/components/store/CoralListing";
import { SubNav } from "@/components/store/SubNav";
import { WordsIn } from "@/components/motion/Text";
import { JsonLd } from "@/components/store/JsonLd";
import { breadcrumbJsonLd, pageMetadata } from "@/modules/storefront/seo";
import { coralNavLabel } from "@/modules/storefront/map";
import { getCoralType, listCoralTypes, listCorals } from "@/modules/storefront/corals";
import { activeOutlets } from "@/modules/outlets/read";

/** Shoppers see live status: this page is read from the database on every visit. */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ type: string }> }): Promise<Metadata> {
  const t = await getCoralType((await params).type);
  return t ? pageMetadata({ title: t.title, description: t.blurb, path: `/corals/${t.slug}` }) : {};
}

export default async function CoralTypePage({
  params,
  searchParams,
}: {
  params: Promise<{ type: string }>;
  searchParams: Promise<{ type?: string | string[]; outlet?: string | string[] }>;
}) {
  const { type } = await params;
  const meta = await getCoralType(type);
  if (!meta) notFound();
  const [types, items, query, open] = await Promise.all([listCoralTypes(), listCorals(type), searchParams, activeOutlets()]);
  const initialType = typeof query.type === "string" ? query.type : undefined;
  const initialOutlet = typeof query.outlet === "string" ? query.outlet : undefined;
  const outlets = open.map((o) => ({ slug: o.slug, name: o.shortName }));

  return (
    <div className="bg-surface">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: coralNavLabel(meta.label), path: `/corals/${meta.slug}` },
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
        <div className="mb-8 border-b border-line">
          <SubNav current={`/corals/${type}`} items={types.map((t) => ({ label: coralNavLabel(t.label), href: `/corals/${t.slug}` }))} />
        </div>
        <CoralListing
          key={`${initialType ?? ""}|${initialOutlet ?? ""}`}
          items={items}
          initialType={initialType}
          initialOutlet={initialOutlet}
          outlets={outlets}
        />
      </div>
    </div>
  );
}
