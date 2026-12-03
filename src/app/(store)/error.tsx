"use client";

import { ErrorScreen } from "@/components/ErrorScreen";

/**
 * A shop page failed: shown inside the shop's layout, so the header, the bag and the footer stay. What it shows and
 * never shows is in ErrorScreen. `retry` asks the server again (Next 16's recommended recovery).
 */
export default function StoreError({ error, retry }: { error: unknown; reset: () => void; retry: () => void }) {
  return <ErrorScreen error={error} onRetry={retry} />;
}
