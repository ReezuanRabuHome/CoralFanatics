import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Admin · Coral Fanatics" },
  // Never indexed, whatever SITE_INDEXABLE says.
  robots: { index: false, follow: false },
};

/** Every admin page sits on the storefront's Deep sea surface (rev 4.3 tokens). */
export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-surface="actinic" data-admin-shell className="surface-actinic min-h-dvh bg-surface text-[14px] text-fg">
      {children}
    </div>
  );
}
