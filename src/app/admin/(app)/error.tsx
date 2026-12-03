"use client";

import { ErrorScreen } from "@/components/ErrorScreen";

/**
 * An admin page failed: shown inside the admin's shell, with a way back to the Overview and the reference to find the
 * error in `dc logs app`. Never the message: a server error's real text stays in the server log. `retry` asks the
 * server again (Next 16's recommended recovery).
 */
export default function AdminError({ error, retry }: { error: unknown; reset: () => void; retry: () => void }) {
  return <ErrorScreen error={error} onRetry={retry} variant="admin" />;
}
