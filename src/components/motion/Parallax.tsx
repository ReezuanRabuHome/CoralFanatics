"use client";

import { useRef } from "react";
import { useReducedMotion, useScrollProgress } from "@/lib/motion";

/** Content drifts slightly slower than the page as it scrolls past (depth). */
export function Parallax({ children, className = "", amount = 10 }: { children: React.ReactNode; className?: string; amount?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useScrollProgress(ref, "view", !reduced);
  return (
    <div ref={ref} className={`overflow-hidden ${className}`} style={{ "--amt": amount } as React.CSSProperties}>
      <div className="parallax-inner h-full w-full">{children}</div>
    </div>
  );
}
