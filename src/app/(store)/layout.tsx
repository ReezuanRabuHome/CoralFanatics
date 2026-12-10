import { BagProvider } from "@/components/store/bag";
import { Header } from "@/components/store/Header";
import { Footer } from "@/components/store/Footer";
import { AnalyticsBeacon } from "@/components/store/AnalyticsBeacon";
import { env } from "@/env";
import { outletsIfAvailable } from "@/modules/outlets/shop";
import { groupsIfAvailable } from "@/modules/storefront/groups";
import { storeDetailsIfAvailable } from "@/modules/store-details/read";

/**
 * Storefront shell. Everything sits on the dark actinic surface unless a page opts into the reading surface.
 * The outlets in the header menu and footer are extra: with the database down they are left out (outletsIfAvailable)
 * and the page itself decides whether it can still show (the policies can; a coral page shows the error page).
 * The group links follow the four groups' names and hidden state; with the database down they show today's words.
 * The footer's phone, WhatsApp and social links are the Owner's Store details, or the code defaults with it down.
 */
export default async function StoreLayout({ children }: { children: React.ReactNode }) {
  const [outlets, groups, details] = await Promise.all([outletsIfAvailable().then((o) => o ?? []), groupsIfAvailable(), storeDetailsIfAvailable()]);
  return (
    <div data-surface="actinic" className="surface-actinic min-h-dvh bg-surface text-fg">
      <BagProvider>
        <a href="#main" className="sr-only z-[80] rounded bg-surface-2 px-4 py-2 text-fg focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
          Skip to content
        </a>
        <Header outlets={outlets} groups={groups} />
        <main id="main">{children}</main>
        <Footer outlets={outlets} groups={groups} contact={details} />
      </BagProvider>
      {/* Cloudflare Web Analytics, only when CF_ANALYTICS_TOKEN is set (shop pages only, not the admin). */}
      <AnalyticsBeacon token={env.CF_ANALYTICS_TOKEN} />
    </div>
  );
}
