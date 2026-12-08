"use client";

import { useRef, type ReactNode } from "react";
import { useInView } from "@/lib/motion";

/** Fixed pseudo-random specks, so the server and the browser draw the same ones (no Math.random in render). */
const SPECKS = Array.from({ length: 16 }, (_, i) => ({
  left: (i * 41 + 7) % 100,
  size: 1.6 + ((i * 7) % 4) * 0.5,
  dx: ((i * 23) % 21) - 10,
  duration: 14 + ((i * 11) % 10),
  delay: -((i * 17) % 22),
}));

/**
 * The hero's water (livelier look, part A), all behind the photo and the words: slow drifting light (soft colour blobs
 * moved by transform), light rays that brighten and fade (opacity), and marine-snow specks rising (transform and
 * opacity). The section also carries the photo frame's gentle float (.hero-float in globals.css).
 * Decorative and hidden from screen readers. The loops pause while the hero is off screen (data-paused) and are off
 * under reduced motion, where the layers stand still. The "Lights on" opening is unchanged.
 */
export function HeroStage({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, 0);
  return (
    <section ref={ref} data-surface="actinic" data-hero data-paused={inView ? "false" : "true"} className="lights-on relative overflow-hidden pt-12">
      <div aria-hidden className="hero-water">
        <div className="hero-blobs">
          <i />
          <i />
          <i />
        </div>
        <div className="hero-rays">
          <span />
          <span />
          <span />
        </div>
        <div className="hero-snow">
          {SPECKS.map((s, i) => (
            <i
              key={i}
              style={
                {
                  left: `${s.left}%`,
                  "--size": `${s.size}px`,
                  "--dx": `${s.dx}px`,
                  animationDuration: `${s.duration}s`,
                  animationDelay: `${s.delay}s`,
                } as React.CSSProperties
              }
            />
          ))}
        </div>
      </div>
      {children}
    </section>
  );
}
