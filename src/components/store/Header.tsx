"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Search, ShoppingBag } from "lucide-react";
import { Badge } from "@/components/brand/Badge";
import { useBag } from "@/components/store/bag";
import { groupLabel, groupShown, type GroupSlug, type ShopGroup } from "@/lib/shop-groups";
import { storeAddress, storeHoursLines, type OutletFacts } from "@/lib/stores";

/** Top menu. The words are gold on every page (client request, 30 Nov). A group's item follows its name and hidden state. */
export const navItems: { label: string; href: string; group?: GroupSlug }[] = [
  { label: "New Arrivals", href: "/new-arrivals" },
  { label: "Corals", href: "/corals/sps", group: "corals" },
  { label: "Marine Life", href: "/marine-life/fish", group: "marine-life" },
  { label: "Equipment", href: "/equipment", group: "equipment" },
  { label: "Our Story", href: "/our-story" },
];

/** The menu items with the groups applied: a hidden group's item drops, a renamed one shows its new name. */
const menuFor = (groups: ShopGroup[]) =>
  navItems.flatMap((n) => (!n.group ? [n] : groupShown(groups, n.group) ? [{ ...n, label: groupLabel(groups, n.group, n.label) }] : []));

/** Routes whose pages sit on the light reading surface (checkout, order lookup, policies). */
const readingRoutes = ["/checkout", "/order-lookup", "/policies"];
type Surface = "actinic" | "reading";

/**
 * Thin, translucent global navigation. Its colours follow the surface underneath it
 * and switch instantly (a cross-fade passed through unreadable mid-tones):
 * the innermost [data-surface] region below the bar (actinic = dark, reading = light).
 */
export function Header({ outlets, groups }: { outlets: (OutletFacts & { id: string })[]; groups: ShopGroup[] }) {
  const pathname = usePathname();
  const items = menuFor(groups);
  // First paint guesses from the route, so reading pages never flash dark.
  const [surface, setSurface] = useState<Surface>(readingRoutes.some((r) => pathname.startsWith(r)) ? "reading" : "actinic");
  // The mobile menu remembers the page it was opened on, so it is closed on any other page: navigating closes it
  // without an effect (and without a render with the menu still open on the new page).
  const [menuOpenOn, setMenuOpenOn] = useState<string | null>(null);
  const menuOpen = menuOpenOn === pathname;
  const setMenuOpen = (open: boolean) => setMenuOpenOn(open ? pathname : null);
  useEffect(() => {
    const header = document.querySelector<HTMLElement>("header[data-site-header]");
    const on = () => {
      const probe = 24;
      const under = document.elementsFromPoint(window.innerWidth / 2, probe).find((el) => !header?.contains(el) && el.closest("[data-surface]"));
      const region = under?.closest<HTMLElement>("[data-surface]");
      setSurface(region?.dataset.surface === "reading" ? "reading" : "actinic");
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
    };
  }, [pathname]);
  const { count, setOpen, addedTick } = useBag();

  const scope = surface === "reading" ? "surface-reading" : "surface-actinic";

  return (
    <>
      <header
        data-site-header
        className={`${scope} fixed inset-x-0 top-0 z-50 border-b border-line/60 bg-surface/80 text-fg backdrop-blur-xl backdrop-saturate-150`}
      >
        <div className="container-wide flex h-12 items-center justify-between">
          <Link href="/" aria-label="Coral Fanatics home" className="shrink-0">
            <Badge size={34} href={null} priority />
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-9 md:flex">
            {items.map((n) => (
              <Link key={n.href} href={n.href} className="text-[14px] font-medium text-gold-text transition-opacity hover:opacity-80">
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="flex items-center gap-1">
            <Link href="/search" aria-label="Search" className="grid size-9 place-items-center opacity-90 hover:opacity-100">
              <Search className="size-[17px]" strokeWidth={1.6} />
            </Link>
            <button
              onClick={() => setOpen(true)}
              aria-label={`Bag, ${count} items`}
              data-bag-icon=""
              className="relative grid size-9 place-items-center opacity-90 hover:opacity-100"
            >
              <ShoppingBag className="size-[17px]" strokeWidth={1.6} />
              {count > 0 && (
                <span
                  key={addedTick}
                  className={`tabular absolute right-0.5 bottom-1 grid size-[15px] place-items-center rounded-full bg-current text-[9px] font-semibold ${addedTick ? "bump" : ""}`}
                >
                  <span className="text-surface">{count}</span>
                </span>
              )}
            </button>
            <button
              className="relative grid size-9 place-items-center md:hidden"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              <span className={`absolute h-px w-[17px] bg-current transition-transform duration-300 ${menuOpen ? "rotate-45" : "-translate-y-[4px]"}`} />
              <span className={`absolute h-px w-[17px] bg-current transition-transform duration-300 ${menuOpen ? "-rotate-45" : "translate-y-[4px]"}`} />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile menu: full-screen, large type */}
      <div
        className={`${scope} fixed inset-0 top-12 z-40 bg-surface text-fg transition-[opacity,visibility] duration-300 md:hidden ${menuOpen ? "visible opacity-100" : "invisible opacity-0"}`}
      >
        {/* Remounts on open so the items arrive in sequence */}
        <nav key={String(menuOpen)} aria-label="Mobile" className="container-wide flex flex-col pt-6">
          {items.map((n, i) => (
            <Link
              key={n.href}
              href={n.href}
              onClick={() => setMenuOpen(false)}
              className="hero-line font-heading py-2 text-[32px] font-medium tracking-[-0.02em] text-gold-text"
              style={{ "--i": i * 0.5 - 1.2 } as React.CSSProperties}
            >
              {n.label}
            </Link>
          ))}
          <div className="hero-line mt-8 flex flex-col gap-3 text-[17px]" style={{ "--i": 1.5 } as React.CSSProperties}>
            <Link href="/search" onClick={() => setMenuOpen(false)} className="text-fg-2">
              Search
            </Link>
            <Link href="/order-lookup" onClick={() => setMenuOpen(false)} className="text-fg-2">
              Check an order
            </Link>
          </div>
          <div className="t-small hero-line mt-10 space-y-1 text-fg-2" style={{ "--i": 2 } as React.CSSProperties}>
            <p className="font-medium text-fg">Visit our stores</p>
            {outlets.map((s) => (
              <div key={s.id} className="pt-2">
                <p className="text-fg">{s.name}</p>
                <p>{storeAddress(s)}</p>
                <p>{storeHoursLines(s).join(". ")}</p>
              </div>
            ))}
          </div>
        </nav>
      </div>
    </>
  );
}
