import Link from "next/link";
import { cn } from "@/lib/cn";

const TABS = [
  { key: "online", label: "Online customers", href: "/admin/customers" },
  { key: "members", label: "Members", href: "/admin/customers/members" },
] as const;

/** The two lists under Customers: online customers (made at checkout) and members (added in the shop). */
export function CustomersTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Customer lists" className="mt-4 -mx-4 overflow-x-auto px-4">
      <ul className="flex min-w-max gap-1 border-b border-line">
        {TABS.map((t) => (
          <li key={t.key}>
            <Link
              href={t.href}
              aria-current={t.key === active ? "page" : undefined}
              className={cn(
                "-mb-px flex h-11 items-center border-b-2 px-3 font-medium",
                t.key === active ? "border-gold-text text-fg" : "border-transparent text-fg-2 hover:text-fg",
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
