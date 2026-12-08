"use client";

import { useEffect, useRef } from "react";
import { scrambleFrame } from "@/lib/decode";

const DURATION_MS = 520;

/**
 * A specimen ID that "decodes" into place when its card is pointed at or focused
 * (part of motion 3), and once when its card is the one centred on a phone (livelier look, part D: the
 * "cardcentre" event from CardGrid). Mono type keeps the width fixed, so nothing shifts.
 * Only the visible copy scrambles; screen readers always get the real code.
 * Under reduced motion it never scrambles.
 */
export function IdDecode({ code, className = "" }: { code: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const visible = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    const text = visible.current;
    const trigger = el?.closest("a") ?? el;
    if (!el || !text || !trigger) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;

    const run = () => {
      if (mq.matches) return;
      cancelAnimationFrame(frame);
      const start = performance.now();
      el.dataset.decoding = "true";
      const tick = (now: number) => {
        const progress = (now - start) / DURATION_MS;
        text.textContent = scrambleFrame(code, progress, Math.random);
        if (progress < 1) {
          frame = requestAnimationFrame(tick);
        } else {
          delete el.dataset.decoding;
        }
      };
      frame = requestAnimationFrame(tick);
    };

    const card = el.closest("[data-card]");
    trigger.addEventListener("mouseenter", run);
    trigger.addEventListener("focus", run);
    card?.addEventListener("cardcentre", run, { once: true });
    return () => {
      trigger.removeEventListener("mouseenter", run);
      trigger.removeEventListener("focus", run);
      card?.removeEventListener("cardcentre", run);
      cancelAnimationFrame(frame);
      text.textContent = code;
      delete el.dataset.decoding;
    };
  }, [code]);

  return (
    <span ref={ref} className={`t-id ${className}`} data-specimen-id data-code={code}>
      <span ref={visible} aria-hidden="true">
        {code}
      </span>
      <span className="sr-only">{code}</span>
    </span>
  );
}
