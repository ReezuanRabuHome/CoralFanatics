import type { Metadata, Viewport } from "next";
import "./globals.css";
import { siteUrl } from "@/config/placeholders";
import { env } from "@/env";
import { robotsMetadata } from "@/modules/storefront/seo";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: "Coral Fanatics · Corals, marine life and reef essentials in Singapore", template: "%s · Coral Fanatics" },
  description: "Discover exceptional corals, marine life and everything you need to build your own reef.",
  // Out of search engines until launch (SITE_INDEXABLE).
  robots: robotsMetadata(env.SITE_INDEXABLE),
};

export const viewport: Viewport = {
  themeColor: "#0a1733",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-SG" data-scroll-behavior="smooth">
      <body className="min-h-dvh">
        <noscript>
          <style>{`.img-fade{opacity:1}.reveal-words .line-in{transform:none!important}`}</style>
        </noscript>
        {children}
      </body>
    </html>
  );
}
