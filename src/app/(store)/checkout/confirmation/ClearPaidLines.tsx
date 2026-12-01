"use client";

import { useEffect } from "react";
import { useBag } from "@/components/store/bag";

const CLEARED = "cf-bag-cleared-orders";

/**
 * Once an order is paid, the bag drops the lines it bought (and keeps anything else). It waits until the stored bag
 * has been read, and does it once per order on this device, so coming back to the confirmation later never takes
 * away something added since. Only order numbers are remembered, never the order itself.
 */
export function ClearPaidLines({ number, keys }: { number: string; keys: string[] }) {
  const { ready, remove } = useBag();
  useEffect(() => {
    if (!ready) return;
    let done: string[] = [];
    try {
      done = JSON.parse(localStorage.getItem(CLEARED) ?? "[]") as string[];
      if (!Array.isArray(done)) done = [];
    } catch {
      /* storage unavailable or unreadable: clear anyway */
    }
    if (done.includes(number)) return;
    for (const k of keys) remove(k);
    try {
      localStorage.setItem(CLEARED, JSON.stringify([...done, number].slice(-20)));
    } catch {
      /* storage unavailable */
    }
  }, [ready, number, keys, remove]);
  return null;
}
