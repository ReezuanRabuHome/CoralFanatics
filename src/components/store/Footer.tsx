import Link from "next/link";
import { groupLabel, groupShown, type ShopGroup } from "@/lib/shop-groups";
import { storeAddressLines, storeHoursLines, type OutletFacts } from "@/lib/stores";
import { LogoBubbles } from "@/components/motion/LogoBubbles";
import type { StoreDetails } from "@/modules/store-details/rules";

type Col = { title: string; links: [string, string][] };

/**
 * The link columns, with the groups applied: the coral links drop when Corals is hidden, the Marine life column takes
 * its group's name and drops when hidden, and Equipment and Additives each drop when hidden (the column with both).
 */
function columnsFor(groups: ShopGroup[]): Col[] {
  const equipment: [string, string][] = [
    ...(groupShown(groups, "equipment") ? [[groupLabel(groups, "equipment", "Equipment"), "/equipment"] as [string, string]] : []),
    ...(groupShown(groups, "additives") ? [[groupLabel(groups, "additives", "Additives"), "/additives"] as [string, string]] : []),
  ];
  const cols: (Col | false)[] = [
    groupShown(groups, "corals") && {
      title: "Shop",
      links: [
        ["New Arrivals", "/new-arrivals"],
        ["SPS Corals", "/corals/sps"],
        ["LPS Corals", "/corals/lps"],
        ["Soft corals", "/corals/soft-corals"],
      ],
    },
    groupShown(groups, "marine-life") && {
      title: groupLabel(groups, "marine-life", "Marine Life"),
      links: [
        ["Marine Fish", "/marine-life/fish"],
        ["Invertebrates", "/marine-life/invertebrates"],
      ],
    },
    equipment.length > 0 && { title: "Equipment", links: equipment },
    {
      title: "Help",
      links: [
        ["Collection & Delivery", "/policies/delivery"],
        ["Livestock Guarantee", "/policies/livestock"],
        ["Order Status", "/order-lookup"],
        ["Contact Us", "/#visit"],
      ],
    },
  ];
  return cols.filter((c): c is Col => c !== false);
}

/** wa.me wants the number as digits only, with the country code and no "+". */
const whatsappHref = (number: string) => `https://wa.me/${number.replace(/\D/g, "")}`;

/**
 * Compact actinic footer: small type, hairline dividers, the logo with its bubbles. The phone, WhatsApp and social links
 * are the Owner's Store details; WhatsApp and the social links show only once saved.
 */
export function Footer({
  outlets,
  groups,
  contact,
}: {
  outlets: (OutletFacts & { id: string })[];
  groups: ShopGroup[];
  contact: Pick<StoreDetails, "phone" | "whatsapp" | "social">;
}) {
  const cols = columnsFor(groups);
  const links = [...(contact.whatsapp ? [{ label: "WhatsApp", href: whatsappHref(contact.whatsapp) }] : []), ...contact.social];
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
              <p>{contact.phone}</p>
              {links.length > 0 && (
                <ul className="space-y-2.5">
                  {links.map((l) => (
                    <li key={`${l.label} ${l.href}`}>
                      <a href={l.href} rel="noopener" target="_blank" className="hover:text-fg hover:underline">
                        {l.label}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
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
              ["Returns & Refunds", "/policies/returns"],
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
