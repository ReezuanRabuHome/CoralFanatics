import type { Metadata } from "next";
import { pageMetadata } from "@/modules/storefront/seo";
import { notFound } from "next/navigation";
import Link from "next/link";
import { DRAFT_NOTICE, parseInline, policyPagesFor, policySlugs, storeValue, type PolicyBlock, type PolicyPage } from "@/modules/policies/content";
import { storeDetailsIfAvailable } from "@/modules/store-details/read";
import { DEFAULT_STORE_DETAILS } from "@/modules/store-details/rules";
import { PolicyOutlets } from "@/components/store/PolicyOutlets";

/**
 * Policy pages: drafts for the owner to edit (src/modules/policies/content.ts, docs/policies-draft.md). Each page says
 * at the top that it is a draft, and every value still to be confirmed is marked in the text. The blanks are the Owner's
 * Store details, read on each visit (the code defaults with the database down), so /policies/livestock reads exactly as
 * the terms the checkout hashes.
 */
// Titles and intros don't depend on the store details: the metadata and the links between pages use the defaults.
const titles = policyPagesFor(DEFAULT_STORE_DETAILS);
const isSlug = (slug: string): slug is keyof typeof titles => Object.hasOwn(titles, slug);

export function generateStaticParams() {
  return policySlugs.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const p = isSlug(slug) ? titles[slug] : undefined;
  return p ? pageMetadata({ title: p.title, description: p.intro, path: `/policies/${slug}` }) : {};
}

function Inline({ src }: { src: string }) {
  return (
    <>
      {parseInline(src).map((n, i) => {
        if (n.type === "strong") return <strong key={i}>{n.text}</strong>;
        if (n.type === "code")
          return (
            <code key={i} className="rounded bg-surface-2 px-1 text-[0.9em]">
              {n.text}
            </code>
          );
        if (n.type === "link")
          return (
            <Link key={i} href={n.href} className="link">
              {n.text}
            </Link>
          );
        if (n.type === "tbc")
          return (
            <span key={i} data-tbc className="text-attention underline decoration-dashed underline-offset-4">
              {n.text}
              {n.suffix && " (to be confirmed)"}
            </span>
          );
        return n.text;
      })}
    </>
  );
}

function Block({ b }: { b: PolicyBlock }) {
  if ("h" in b) return <h2 className="t-title mt-12 text-[1.75rem] first:mt-0">{b.h}</h2>;
  if ("p" in b)
    return (
      <p className="mt-4">
        <Inline src={b.p} />
      </p>
    );
  if ("ul" in b || "ol" in b) {
    const items = "ul" in b ? b.ul : b.ol;
    const List = "ul" in b ? "ul" : "ol";
    return (
      <List className={`mt-4 space-y-3 pl-6 ${"ul" in b ? "list-disc" : "list-decimal"} marker:text-fg-3`}>
        {items.map((item) => (
          <li key={item} className="pl-1">
            <Inline src={item} />
          </li>
        ))}
      </List>
    );
  }
  return (
    <div className="mt-6">
      <PolicyOutlets />
    </div>
  );
}

export default async function PolicyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isSlug(slug)) notFound();
  const d = await storeDetailsIfAvailable();
  const p: PolicyPage = policyPagesFor(d)[slug];
  return (
    <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
      <div className="container-content max-w-[760px] pt-28 pb-24 lg:pt-36">
        <div role="note" className="mb-10 rounded-[10px] border border-dashed border-attention p-5">
          <p className="font-semibold text-attention">{DRAFT_NOTICE}</p>
          <p className="t-small mt-1 text-fg-2">
            The shop is still writing this policy. Values{" "}
            <span className="text-attention underline decoration-dashed underline-offset-4">marked like this</span> are still to be decided.
          </p>
        </div>
        <h1 className="t-section">{p.title}</h1>
        <p className="t-sub mt-4 text-fg-2">{p.intro}</p>
        <div className="mt-12 text-[17px] leading-relaxed break-words">
          {p.blocks.map((b, i) => (
            <Block key={i} b={b} />
          ))}
        </div>
        <nav aria-label="Policies" className="t-small mt-16 border-t border-line pt-6 text-fg-2">
          <p>
            Questions? Email <Inline src={storeValue(d, "email", d.email)} /> or call <Inline src={storeValue(d, "phone", d.phone)} />.
          </p>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
            {policySlugs
              .filter((s) => s !== slug)
              .map((s) => (
                <li key={s}>
                  <Link href={`/policies/${s}`} className="link">
                    {titles[s].title}
                  </Link>
                </li>
              ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
