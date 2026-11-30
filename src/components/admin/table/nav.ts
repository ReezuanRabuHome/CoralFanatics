"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** Changes some address params (null removes one) and keeps every other param as it is. */
export function useParamsNav() {
  const router = useRouter();
  const pathname = usePathname();
  const current = useSearchParams();
  return (changes: Record<string, string | null | undefined>) => {
    const p = new URLSearchParams(current.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    router.push(`${pathname}?${p.toString()}`);
  };
}
