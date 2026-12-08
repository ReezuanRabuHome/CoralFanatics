"use client";

import { useEffect, useRef, useState } from "react";
import type { SpecimenStatus } from "@/modules/storefront/types";
import { specimenStatusMeta } from "@/components/StatusBadge";
import { useInView } from "@/lib/motion";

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
 * With `live` (the coral's own page), the Available dot pulses softly while the status really is Available and the
 * label is on screen (data-pulse; CSS .flip-dot-pulse, none under reduced motion).
 */
export function StatusFlip({ status, from, live = false }: { status: SpecimenStatus; from?: SpecimenStatus; live?: boolean }) {
  const [shown, setShown] = useState<SpecimenStatus>(from ?? status);
  const [turning, setTurning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  // `live` (the coral's own page, livelier look part F): the Available dot pulses softly, only while on screen.
  const onScreen = useInView(root);
  const pulse = live && shown === "AVAILABLE" && status === "AVAILABLE";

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
    <span ref={root} className="flip" data-status-flip data-status={status} data-pulse={pulse ? (onScreen ? "on" : "paused") : undefined}>
      <span data-tone={tone} data-turning={turning ? "true" : "false"} className="flip-face">
        <span aria-hidden className={`flip-dot flip-dot-${tone}${pulse ? " flip-dot-pulse" : ""}`} />
        {label[shown]}
      </span>
    </span>
  );
}
