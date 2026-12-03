"use client";

import { ErrorScreen } from "@/components/ErrorScreen";

/**
 * A page outside the shop's and the admin's own error pages failed (for example the shop's layout itself). Same
 * Deep sea surface as the 404 page; what it shows and never shows is in ErrorScreen. `retry` asks the server again
 * (Next 16's recommended recovery; `reset` would only re-render what already failed).
 */
export default function RootError({ error, retry }: { error: unknown; reset: () => void; retry: () => void }) {
  return (
    <main data-surface="actinic" className="surface-actinic flex min-h-dvh flex-col justify-center bg-surface text-fg">
      <ErrorScreen error={error} onRetry={retry} />
    </main>
  );
}
