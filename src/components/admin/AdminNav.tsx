"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import {
  ArrowUpRight,
  BarChart3,
  Boxes,
  CircleHelp,
  Diamond,
  FolderTree,
  Images,
  Leaf,
  LayoutDashboard,
  LogOut,
  MoreHorizontal,
  Package,
  Receipt,
  ScrollText,
  Server,
  Settings,
  Tag,
  UserCog,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { authClient } from "@/modules/auth/auth-client";
import { cn } from "@/lib/cn";

export type NavItem = { label: string; href: string; icon: keyof typeof ICONS };

const ICONS = {
  overview: LayoutDashboard,
  orders: Receipt,
  livestock: Diamond,
  species: Leaf,
  categories: FolderTree,
  Leaf,
  products: Package,
  inbox: Images,
  brands: Tag,
  inventory: Boxes,
  customers: Users,
  reports: BarChart3,
  users: UserCog,
  settings: Settings,
  audit: ScrollText,
  system: Server,
  help: CircleHelp,
};

/** The menu item for this page: the one whose address matches it most closely (Audit log, not Settings, on /admin/settings/audit). */
function useIsActive(items: NavItem[]) {
  const path = usePathname();
  const matches = (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(href + "/"));
  const best = items.filter((n) => matches(n.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (href: string) => href === best;
}

export function AdminNav({ items }: { items: NavItem[] }) {
  const isActive = useIsActive(items);
  return (
    <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="Admin">
      {items.map((n) => {
        const Icon = ICONS[n.icon];
        const active = isActive(n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-9 items-center gap-3 rounded-[6px] px-3 font-medium",
              active ? "bg-surface-3 text-fg" : "text-fg-2 hover:bg-surface-3/60 hover:text-fg",
            )}
          >
            <Icon className="size-4" strokeWidth={1.75} aria-hidden />
            {n.label}
          </Link>
        );
      })}
      <div className="my-3 border-t border-line" />
      <Link href="/" className="flex h-9 items-center gap-3 rounded-[6px] px-3 font-medium text-fg-2 hover:bg-surface-3/60 hover:text-fg">
        <ArrowUpRight className="size-4" strokeWidth={1.75} aria-hidden />
        View store
      </Link>
    </nav>
  );
}

/** The tabs shown across the bottom below 1024 px: the first three items, then More (a sheet with the rest). */
const TAB_COUNT = 3;
const tabClass = (on: boolean) => cn("flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium", on ? "text-fg" : "text-fg-2");

export function MobileTabs({ items }: { items: NavItem[] }) {
  const isActive = useIsActive(items);
  const [open, setOpen] = useState(false);
  // Marks the menu as interactive, so journeys don't tap More before React has taken over.
  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const overflow = items.length > TAB_COUNT + 1;
  const tabs = overflow ? items.slice(0, TAB_COUNT) : items;
  const more = overflow ? items.slice(TAB_COUNT) : [];
  return (
    <nav aria-label="Admin mobile" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface-2 lg:hidden print:hidden">
      {tabs.map((n) => {
        const Icon = ICONS[n.icon];
        return (
          <Link key={n.href} href={n.href} aria-current={isActive(n.href) ? "page" : undefined} className={tabClass(isActive(n.href))}>
            <Icon className="size-5" strokeWidth={1.75} aria-hidden />
            {n.label}
          </Link>
        );
      })}
      {overflow && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <button type="button" className={tabClass(more.some((n) => isActive(n.href)))} data-hydrates="" data-ready={ready ? "true" : undefined}>
              <MoreHorizontal className="size-5" strokeWidth={1.75} aria-hidden />
              More
            </button>
          </DialogTrigger>
          <DialogContent title="More" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <ul className="-my-2">
              {more.map((n) => {
                const Icon = ICONS[n.icon];
                return (
                  <li key={n.href}>
                    <Link
                      href={n.href}
                      onClick={() => setOpen(false)}
                      aria-current={isActive(n.href) ? "page" : undefined}
                      className={cn(
                        "flex h-11 items-center gap-3 rounded-[6px] px-3 text-[15px] font-medium hover:bg-surface-3",
                        isActive(n.href) ? "bg-surface-3 text-fg" : "text-fg-2 hover:text-fg",
                      )}
                    >
                      <Icon className="size-4" strokeWidth={1.75} aria-hidden />
                      {n.label}
                    </Link>
                  </li>
                );
              })}
              <li>
                <Link
                  href="/"
                  onClick={() => setOpen(false)}
                  className="flex h-11 items-center gap-3 rounded-[6px] px-3 text-[15px] font-medium text-fg-2 hover:bg-surface-3 hover:text-fg"
                >
                  <ArrowUpRight className="size-4" strokeWidth={1.75} aria-hidden />
                  View store
                </Link>
              </li>
            </ul>
          </DialogContent>
        </Dialog>
      )}
    </nav>
  );
}

export function SignOutButton({ className, compact }: { className?: string; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      className={className}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await authClient.signOut();
        router.replace("/admin/sign-in");
        router.refresh();
      }}
    >
      <LogOut aria-hidden />
      <span className={compact ? "sr-only" : undefined}>Sign out</span>
    </Button>
  );
}
