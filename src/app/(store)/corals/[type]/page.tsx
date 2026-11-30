import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { CoralListing } from "@/components/store/CoralListing";
import { SubNav } from "@/components/store/SubNav";
import { WordsIn } from "@/components/motion/Text";
import { coralTypes, specimens, type CoralType } from "@/data/sample";

export function generateStaticParams() {
  return Object.keys(coralTypes).map((type) => ({ type }));
}

export async function generateMetadata({ params }: { params: Promise<{ type: string }> }): Promise<Metadata> {
  const { type } = await params;
  const t = coralTypes[type as CoralType];
  return t ? { title: `${t.label} corals`, description: t.blurb } : {};
}

export default async function CoralTypePage({ params }: { params: Promise<{ type: string }> }) {
  const { type } = await params;
  const meta = coralTypes[type as CoralType];
  if (!meta) notFound();
  const items = specimens.filter((s) => s.type === type);

  return (
    <div className="bg-surface">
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
          <SubNav
            current={`/corals/${type}`}
            items={(Object.keys(coralTypes) as CoralType[]).map((t) => ({
              label: `${coralTypes[t].label} Corals`.replace("Mushrooms Corals", "Mushrooms"),
              href: `/corals/${t}`,
            }))}
          />
        </div>
        <CoralListing items={items} />
      </div>
    </div>
  );
}
