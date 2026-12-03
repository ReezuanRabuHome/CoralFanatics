import type { Metadata } from "next";
import { pageMetadata } from "@/modules/storefront/seo";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Photo } from "@/components/Photo";
import { DiveTorch } from "@/components/story/DiveTorch";
import { storeAddress, storeHoursLines } from "@/lib/stores";
import { OUTLETS_UNAVAILABLE, outletsIfAvailable } from "@/modules/outlets/shop";

export const metadata: Metadata = pageMetadata({
  title: "Our story",
  description: "A reef shop in Singapore for hobbyists who care about every piece in their tank.",
  path: "/our-story",
});

export default async function OurStoryPage() {
  const outlets = await outletsIfAvailable();
  return (
    <>
      <section className="pt-32 pb-16 lg:pt-40 lg:pb-20">
        <div className="container-wide">
          <p className="eyebrow hero-line">Our story</p>
          <h1 className="t-hero hero-line mt-4 max-w-[14ch]" style={{ "--i": 1 } as React.CSSProperties}>
            Driven by a passion for the reef
          </h1>
          <p className="t-sub hero-line mt-6 max-w-[40ch] text-fg-2" style={{ "--i": 2 } as React.CSSProperties}>
            A specialist reef shop in Singapore, for hobbyists who care about every piece in their tank.
          </p>
        </div>
      </section>

      <DiveTorch
        src="/photos/chalice-orange-teal.jpg"
        alt="Orange and teal chalice coral at Coral Fanatics"
        title="On a night dive, the torch finds the colour"
        caption="[DRAFT COPY: to be written with the owner]"
      />

      <section className="py-20 lg:py-28">
        <div className="container-wide grid gap-3 md:grid-cols-3 md:gap-4">
          {[
            ["/photos/hammer-green.jpg", "Hammer coral"],
            ["/photos/blue-tangs.jpg", "Regal blue tangs"],
            ["/photos/ricordea-yuma-orange.jpg", "Ricordea yuma"],
          ].map(([src, alt]) => (
            <div key={src} className="reveal overflow-hidden rounded-[10px] border border-line">
              <Photo src={src} alt={`${alt} at Coral Fanatics`} ratio="4 / 5" sizes="(min-width: 768px) 33vw, 100vw" />
            </div>
          ))}
        </div>
        <div className="container-wide reveal mt-16 max-w-[760px] space-y-5 text-[19px] leading-relaxed">
          <p>Every coral in our shop is photographed as it is and sold as that exact piece, so what you see is what you take home.</p>
          <p className="text-fg-2">
            The full story of Coral Fanatics, how it started and who&rsquo;s behind it, is being written with the owner and will appear here.
          </p>
        </div>
      </section>

      <section className="border-t border-line py-20">
        <div className="container-wide reveal">
          <p className="eyebrow">Visit</p>
          <h2 className="t-title mt-3">Come and see the tanks</h2>
          {!outlets && <p className="t-sub mt-5 text-fg-2">{OUTLETS_UNAVAILABLE}</p>}
          <div className="mt-5 grid gap-6 sm:grid-cols-2 sm:gap-10">
            {(outlets ?? []).map((s) => (
              <div key={s.id}>
                <h3 className="text-[17px] font-medium text-fg">{s.name}</h3>
                <address className="t-sub mt-1 text-fg-2 not-italic">{storeAddress(s)}</address>
                {storeHoursLines(s).map((l) => (
                  <p key={l} className="t-sub text-fg-2">
                    {l}
                  </p>
                ))}
              </div>
            ))}
          </div>
          <Link href="/new-arrivals" className="link mt-6 text-[17px]">
            See what&rsquo;s new <ChevronRight className="size-4" strokeWidth={2} />
          </Link>
        </div>
      </section>
    </>
  );
}
