import { Pill } from "@/components/StatusBadge";
import { STATE_LABEL } from "@/modules/inventory/query";
import type { StockState } from "@/modules/inventory/stock";

const TONE = { ok: "success", low: "warning", out: "danger" } as const;

/** In stock, Low or Out, in words with colour. */
export function StatePill({ state }: { state: StockState }) {
  return (
    <span data-stock-state="">
      <Pill tone={TONE[state]}>{STATE_LABEL[state]}</Pill>
    </span>
  );
}
