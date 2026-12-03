"use client";

import "./globals.css";
import { ErrorScreen } from "@/components/ErrorScreen";

/**
 * The root layout itself failed, so this replaces it: its own <html> and <body>, the shop's styles imported here
 * (Next doesn't carry them over), and a plain <title> (metadata isn't available in an error file). What it shows and
 * never shows is in ErrorScreen.
 */
export default function GlobalError({ error, retry }: { error: unknown; reset: () => void; retry: () => void }) {
  return (
    <html lang="en-SG">
      <body className="min-h-dvh">
        <title>Something went wrong · Coral Fanatics</title>
        <main data-surface="actinic" className="surface-actinic flex min-h-dvh flex-col justify-center bg-surface text-fg">
          <ErrorScreen error={error} onRetry={retry} />
        </main>
      </body>
    </html>
  );
}
