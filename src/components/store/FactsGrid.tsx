import Link from "next/link";
import { Store, Truck } from "lucide-react";
import type { fulfilmentTexts } from "@/modules/store-details/rules";

/** Key facts as simple rows: label left, value right. */
export function FactsGrid({ facts }: { facts: [string, string][] }) {
  return (
    <dl className="border-t border-line">
      {facts.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-4 border-b border-line py-3 text-[15px]">
          <dt className="text-[15px] text-fg-2">{k}</dt>
          <dd className="text-right font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Collection and delivery in two rows; the texts follow the Owner's Store details (fulfilmentTexts). */
export function FulfilmentSummary({ livestock, texts }: { livestock: boolean; texts: ReturnType<typeof fulfilmentTexts> }) {
  const rows = [
    { icon: Store, ...texts.collection },
    { icon: Truck, ...(livestock ? texts.delivery : texts.deliveryDryGoods) },
  ];
  return (
    <ul className="space-y-4">
      {rows.map((r) => (
        <li key={r.title} className="flex gap-3.5">
          <r.icon className="mt-0.5 size-5 shrink-0" strokeWidth={1.5} aria-hidden />
          <div>
            <p className="text-[15px] font-semibold">{r.title}</p>
            <p className="t-small text-fg-2">{r.detail}</p>
          </div>
        </li>
      ))}
      {livestock && (
        <li className="t-small pl-[34px]">
          <Link href="/policies/livestock" className="link">
            Livestock policy
          </Link>
        </li>
      )}
    </ul>
  );
}
