import Link from "next/link";

/**
 * The outlet filter (outlets design, decision 4): "All outlets" and one chip per open outlet, as links that set or
 * clear `?outlet=<slug>`. Plain links, so the keyboard and screen readers use them like any link; the chosen one is
 * aria-current. The row scrolls on its own on a phone, never the page. No hooks: server and client pages both use it.
 * The filter is a view of the same page, so canonical URLs and the sitemap never carry it.
 */
export type OutletChip = { slug: string; name: string };

const chip = (on: boolean) =>
  `inline-flex h-9 items-center rounded-md px-4 text-[14px] whitespace-nowrap transition-colors ${on ? "bg-fg text-surface" : "bg-surface-3 text-fg hover:bg-line"}`;

export function OutletChips({
  outlets,
  current,
  href,
  className = "",
}: {
  outlets: OutletChip[];
  current?: string;
  /** The page's address with this outlet chosen (undefined: every outlet). */
  href: (slug?: string) => string;
  className?: string;
}) {
  if (outlets.length < 2) return null;
  return (
    <nav aria-label="Filter by outlet" className={`no-scrollbar -mx-5 overflow-x-auto px-5 md:mx-0 md:px-0 ${className}`} data-outlet-filter="">
      <div className="flex items-center gap-3">
        <span className="t-small whitespace-nowrap text-fg-2" aria-hidden>
          Outlet
        </span>
        <ul className="flex items-center gap-2">
          <li>
            <Link href={href()} scroll={false} aria-current={!current ? "page" : undefined} className={chip(!current)}>
              All outlets
            </Link>
          </li>
          {outlets.map((o) => (
            <li key={o.slug}>
              <Link href={href(o.slug)} scroll={false} aria-current={current === o.slug ? "page" : undefined} className={chip(current === o.slug)}>
                {o.name}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

/** The `?outlet=` value if it names one of the outlets, else undefined (an unknown or old slug shows everything). */
export const chosenOutlet = (raw: string | string[] | null | undefined, outlets: OutletChip[]): string | undefined => {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v && outlets.some((o) => o.slug === v) ? v : undefined;
};
