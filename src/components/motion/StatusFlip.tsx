"use client";

import { useEffect, useRef, useState } from "react";
import type { SpecimenStatus } from "@/modules/storefront/types";
import { specimenStatusMeta } from "@/components/StatusBadge";

const HALF_MS = 180;

/** Short labels for the flip; the longer explanatory copy stays on the page around it. */
const label: Record<SpecimenStatus, string> = {
  AVAILABLE: "Available",
  RESERVED: "Reserved",
  SOLD: "Sold",
  UNAVAILABLE: "Unavailable",
  DRAFT: "Draft",
};

/**
 * A specimen's status label that flips over like a split-flap board when the
 * status really changes (motion 5). With `from`, it plays once on mount from that
 * status (e.g. Reserved → Sold on the confirmation page). Under reduced motion the
 * text swaps instantly. data-status always holds the final status.
 */
export function StatusFlip({ status, from }: { status: SpecimenStatus; from?: SpecimenStatus }) {
  const [shown, setShown] = useState<SpecimenStatus>(from ?? status);
  const [turning, setTurning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (shown === status) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // The flip starts on the next frame (a timer, not a state change in the effect itself): turn the old face away,
    // then show the new one. Under reduced motion the text swaps on that frame, with no turn.
    const frame = requestAnimationFrame(() => {
      if (reduced) {
        setShown(status);
        return;
      }
      setTurning(true);
      timer.current = setTimeout(() => {
        setShown(status);
        setTurning(false);
      }, HALF_MS);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [status, shown]);

  const tone = specimenStatusMeta[shown].tone;
  return (
    <span className="flip" data-status-flip data-status={status}>
      <span data-tone={tone} data-turning={turning ? "true" : "false"} className="flip-face">
        <span aria-hidden className={`flip-dot flip-dot-${tone}`} />
        {label[shown]}
      </span>
    </span>
  );
}
