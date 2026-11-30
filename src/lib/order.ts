import type { PhotoRef } from "@/modules/storefront/types";

/** Prototype order hand-off between checkout, confirmation and order lookup (sessionStorage). */
export interface SavedOrder {
  number: string;
  email: string;
  name: string;
  method: "COLLECTION" | "DELIVERY";
  when: string;
  items: { title: string; subtitle: string; qty: number; unitCents: number; photo?: PhotoRef | string; specimen: boolean; code?: string }[];
  subtotalCents: number;
  deliveryCents: number;
  totalCents: number;
}

export function readLastOrder(): SavedOrder | null {
  try {
    const raw = sessionStorage.getItem("cf-last-order");
    return raw ? (JSON.parse(raw) as SavedOrder) : null;
  } catch {
    return null;
  }
}
