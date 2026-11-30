import { BagProvider } from "@/components/store/bag";
import { Header } from "@/components/store/Header";
import { Footer } from "@/components/store/Footer";

/** Storefront shell. Everything sits on the dark actinic surface unless a page opts into the reading surface. */
export default function StoreLayout({ children }: { children: React.ReactNode }) {
  return (
    <BagProvider>
      <div data-surface="actinic" className="surface-actinic min-h-dvh bg-surface text-fg">
        <a href="#main" className="sr-only z-[80] rounded bg-surface-2 px-4 py-2 text-fg focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
          Skip to content
        </a>
        <Header />
        <main id="main">{children}</main>
        <Footer />
      </div>
    </BagProvider>
  );
}
