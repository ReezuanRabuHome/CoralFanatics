"use client";

/** A pinned statement whose words fill in from faint to solid as the visitor scrolls. */
import { useRef } from "react";
import { useReducedMotion, useScrollProgress } from "@/lib/motion";

export function Statement({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  useScrollProgress(ref, "pinned", !reduced);
  const words = text.split(" ");
  return (
    <section ref={ref} className="statement relative bg-white" style={{ height: reduced ? "auto" : "190svh" }}>
      <div className={`${reduced ? "py-28" : "sticky top-0 flex h-[100svh] items-center"}`}>
        <p className="container-content max-w-[1060px] text-[clamp(2rem,1.2rem+3.6vw,4.25rem)] leading-[1.08] font-semibold tracking-[-0.032em]">
          <span className="sr-only">{text}</span>
          <span aria-hidden="true">
            {words.map((w, i) => (
              <span key={i} className="fill-word" style={{ "--i": i, "--n": words.length } as React.CSSProperties}>
                {w}{" "}
              </span>
            ))}
          </span>
        </p>
      </div>
    </section>
  );
}
