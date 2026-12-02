import Link from "next/link";
import { store } from "@/config/placeholders";
import { storeAddressLines, storeHoursLines, type OutletFacts } from "@/lib/stores";
import { LogoBubbles } from "@/components/motion/LogoBubbles";

const cols = [
  {
    title: "Shop",
    links: [
      ["New Arrivals", "/new-arrivals"],
      ["SPS Corals", "/corals/sps"],
      ["LPS Corals", "/corals/lps"],
      ["Soft corals", "/corals/soft-corals"],
    ],
  },
  {
    title: "Marine Life",
    links: [
      ["Marine Fish", "/marine-life/fish"],
      ["Invertebrates", "/marine-life/invertebrates"],
    ],
  },
  {
    title: "Equipment",
    links: [
      ["Equipment", "/equipment"],
      ["Additives", "/additives"],
    ],
  },
  {
    title: "Help",
    links: [
      ["Collection & Delivery", "/policies/delivery"],
      ["Livestock Policy", "/policies/livestock"],
      ["Order Status", "/order-lookup"],
      ["Contact Us", "/#visit"],
    ],
  },
] as const;

/** Compact actinic footer: small type, hairline dividers, the logo with its bubbles. */
export function Footer({ outlets }: { outlets: (OutletFacts & { id: string })[] }) {
  return (
    <footer className="border-t border-line bg-surface text-[12px] leading-[1.35] text-fg-2">
      <div className="container-wide py-10">
        <p className="border-b border-line pb-4">Livestock photographs show the actual specimen unless marked as representative. Colours vary with lighting.</p>
        <div className="grid grid-cols-2 gap-x-6 gap-y-8 py-8 md:grid-cols-5">
          {cols.map((c) => (
            <div key={c.title}>
              <h2 className="mb-3 font-semibold text-fg">{c.title}</h2>
              <ul className="space-y-2.5">
                {c.links.map(([label, href]) => (
                  <li key={href}>
                    <Link href={href} className="hover:text-fg hover:underline">
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="col-span-2 md:col-span-1">
            <h2 className="mb-3 font-semibold text-fg">Visit</h2>
            <div className="space-y-4">
              {outlets.map((s) => (
                <address key={s.id} className="not-italic">
                  <p className="font-medium text-fg">{s.name}</p>
                  {[...storeAddressLines(s), ...storeHoursLines(s)].map((l) => (
                    <p key={l} className="mt-1">
                      {l}
                    </p>
                  ))}
                </address>
              ))}
              <p>{store.phone}</p>
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-4 border-t border-line pt-6 md:flex-row md:items-center md:justify-between">
          <LogoBubbles size={72} />
          <p>Copyright © {new Date().getFullYear()} Coral Fanatics. All rights reserved.</p>
          <ul className="flex flex-wrap divide-x divide-line">
            {[
              ["Terms of Sale", "/policies/terms"],
              ["Privacy Policy", "/policies/privacy"],
              ["Livestock Terms", "/policies/livestock"],
              ["Returns", "/policies/returns"],
            ].map(([l, h]) => (
              <li key={h} className="px-2.5 first:pl-0">
                <Link href={h!} className="hover:text-fg hover:underline">
                  {l}
                </Link>
              </li>
            ))}
          </ul>
          <p>Singapore</p>
        </div>
      </div>
    </footer>
  );
}
