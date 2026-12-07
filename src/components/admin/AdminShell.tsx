import Image from "next/image";
import Link from "next/link";
import { Plus, Search } from "lucide-react";
import type { Permission } from "@/modules/auth/permissions";
import { isActorAllowed, type Actor } from "@/modules/auth/session";
import { AdminNav, MobileTabs, SignOutButton, type NavItem } from "./AdminNav";

/** Menu items and the permission each needs. Showing or hiding them is cosmetic: every page checks again. */
const NAV: (NavItem & { permission: Permission })[] = [
  { label: "Overview", href: "/admin", icon: "overview", permission: "dashboard.view" },
  { label: "Orders", href: "/admin/orders", icon: "orders", permission: "orders.view" },
  { label: "Livestock", href: "/admin/livestock", icon: "livestock", permission: "livestock.status" },
  { label: "Species", href: "/admin/species", icon: "species", permission: "catalog.edit" },
  { label: "Categories", href: "/admin/categories", icon: "categories", permission: "catalog.edit" },
  { label: "Products", href: "/admin/products", icon: "products", permission: "catalog.edit" },
  { label: "Photo inbox", href: "/admin/inbox", icon: "inbox", permission: "catalog.edit" },
  { label: "Brands", href: "/admin/brands", icon: "brands", permission: "catalog.edit" },
  { label: "Inventory", href: "/admin/inventory", icon: "inventory", permission: "inventory.adjust" },
  { label: "Customers", href: "/admin/customers", icon: "customers", permission: "customers.view" },
  { label: "Reports", href: "/admin/reports", icon: "reports", permission: "reports.view" },
  { label: "Users & roles", href: "/admin/users", icon: "users", permission: "users.manage" },
  { label: "Settings", href: "/admin/settings", icon: "settings", permission: "settings.manage" },
  { label: "Audit log", href: "/admin/settings/audit", icon: "audit", permission: "audit.view" },
  { label: "System", href: "/admin/system", icon: "system", permission: "system.view" },
  // Every role has dashboard.view, so everyone gets the guide.
  { label: "Help", href: "/admin/help", icon: "help", permission: "dashboard.view" },
];

const ROLE: Record<Actor["role"], string> = { OWNER: "Owner", DEVELOPER: "Developer", STAFF: "Staff" };

export async function AdminShell({ actor, children }: { actor: Actor; children: React.ReactNode }) {
  const allowed: NavItem[] = [];
  for (const { permission, ...item } of NAV) if (await isActorAllowed(actor, permission)) allowed.push(item);
  const canAddSpecimen = await isActorAllowed(actor, "catalog.edit");

  return (
    <div className="min-h-dvh">
      <a href="#admin-main" className="sr-only z-[80] rounded bg-surface-2 px-4 py-2 focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        Skip to content
      </a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-surface-2 lg:flex print:hidden">
        <Link href="/admin" className="flex h-16 items-center gap-3 border-b border-line px-5">
          <Image src="/brand/mark.png" alt="" width={36} height={21} className="h-auto w-9" />
          <span className="leading-tight">
            <span className="block font-heading text-[16px] font-medium">Coral Fanatics</span>
            <span className="block text-xs text-fg-2">Admin</span>
          </span>
        </Link>
        <AdminNav items={allowed} />
        <div className="border-t border-line p-4">
          <p className="truncate font-semibold">{actor.name}</p>
          <p className="text-xs text-fg-2">{ROLE[actor.role]}</p>
          <SignOutButton className="mt-3 w-full" />
        </div>
      </aside>

      <div className="lg:pl-60 print:pl-0">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-surface/95 px-4 backdrop-blur lg:h-16 lg:px-8 print:hidden">
          <Image src="/brand/mark.png" alt="Coral Fanatics" width={32} height={19} className="h-auto w-8 lg:hidden" />
          <label className="relative max-w-md flex-1">
            <span className="sr-only">Search (prototype)</span>
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-3" aria-hidden />
            <input
              className="h-9 w-full rounded-[6px] border border-field bg-surface-2 pr-3 pl-9 text-sm text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
              placeholder="Search orders, specimen ID, products…"
            />
          </label>
          {canAddSpecimen && (
            <Link
              href="/admin/livestock/new"
              aria-label="New coral"
              className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-[6px] bg-accent px-3 text-sm font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]"
            >
              <Plus className="size-4" aria-hidden /> <span className="hidden sm:inline">New coral</span>
            </Link>
          )}
          <SignOutButton className="lg:hidden" compact />
        </header>
        <main id="admin-main" className="px-4 py-6 pb-24 lg:px-8 lg:py-8 print:p-0">
          {children}
        </main>
      </div>

      <MobileTabs items={allowed} />
    </div>
  );
}
