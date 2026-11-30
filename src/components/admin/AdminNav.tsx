"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import {
  ArrowUpRight,
  BarChart3,
  Boxes,
  Diamond,
  FolderTree,
  Leaf,
  LayoutDashboard,
  LogOut,
  Package,
  Receipt,
  Server,
  Settings,
  Tag,
  UserCog,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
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
  brands: Tag,
  inventory: Boxes,
  customers: Users,
  reports: BarChart3,
  users: UserCog,
  settings: Settings,
  system: Server,
};

function useIsActive() {
  const path = usePathname();
  return (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(href + "/"));
}

export function AdminNav({ items }: { items: NavItem[] }) {
  const isActive = useIsActive();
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

export function MobileTabs({ items }: { items: NavItem[] }) {
  const isActive = useIsActive();
  return (
    <nav aria-label="Admin mobile" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface-2 lg:hidden">
      {items.map((n) => {
        const Icon = ICONS[n.icon];
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={isActive(n.href) ? "page" : undefined}
            className={cn("flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium", isActive(n.href) ? "text-fg" : "text-fg-2")}
          >
            <Icon className="size-5" strokeWidth={1.75} aria-hidden />
            {n.label}
          </Link>
        );
      })}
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
