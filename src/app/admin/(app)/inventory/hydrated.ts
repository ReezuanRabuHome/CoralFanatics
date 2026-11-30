"use client";

import { useSyncExternalStore } from "react";

/** False on the server and during hydration, true once React has taken over the page. Journeys wait on it. */
export const useHydrated = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
