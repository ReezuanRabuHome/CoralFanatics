import type { Metadata, Viewport } from "next";
import "./globals.css";
import { siteUrl } from "@/config/placeholders";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: "Coral Fanatics · Corals, marine life and reef essentials in Singapore", template: "%s · Coral Fanatics" },
  description: "Discover exceptional corals, marine life and everything you need to build your own reef.",
  // Phase 1 prototype: keep out of search engines.
  robots: { index: false, follow: false },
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
        {/* Prototype marker: placeholders.md requires placeholders to be identifiable outside production. */}
        <div
          data-prototype-marker
          className="surface-actinic pointer-events-none fixed right-3 bottom-3 z-[70] rounded-md border border-line bg-surface-3/90 px-3 py-1.5 font-mono text-[11px] text-fg backdrop-blur max-lg:bottom-20"
        >
          Prototype · sample data
        </div>
      </body>
    </html>
  );
}
