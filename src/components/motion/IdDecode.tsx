"use client";

import { useEffect, useRef } from "react";
import { scrambleFrame } from "@/lib/decode";

const DURATION_MS = 520;

/**
 * A specimen ID that "decodes" into place when its card is pointed at or focused
 * (part of motion 3). Mono type keeps the width fixed, so nothing shifts.
 * Under reduced motion it never scrambles.
 */
export function IdDecode({ code, className = "" }: { code: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    const trigger = el?.closest("a") ?? el;
    if (!el || !trigger) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;

    const run = () => {
      if (mq.matches) return;
      cancelAnimationFrame(frame);
      const start = performance.now();
      el.dataset.decoding = "true";
      const tick = (now: number) => {
        const progress = (now - start) / DURATION_MS;
        el.textContent = scrambleFrame(code, progress, Math.random);
        if (progress < 1) {
          frame = requestAnimationFrame(tick);
        } else {
          delete el.dataset.decoding;
        }
      };
      frame = requestAnimationFrame(tick);
    };

    trigger.addEventListener("mouseenter", run);
    trigger.addEventListener("focus", run);
    return () => {
      trigger.removeEventListener("mouseenter", run);
      trigger.removeEventListener("focus", run);
      cancelAnimationFrame(frame);
      el.textContent = code;
      delete el.dataset.decoding;
    };
  }, [code]);

  return (
    <span ref={ref} className={`t-id ${className}`} data-specimen-id data-code={code}>
      {code}
    </span>
  );
}
