"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Photo } from "@/components/Photo";
import { depthAt } from "@/lib/depth";
import { useInView } from "@/lib/motion";

export type DepthStop = {
  depth: string;
  light: string;
  title: string;
  line: string;
  href: string;
  photo: string;
  count: number;
  /** Link text, e.g. "Shop 9 SPS corals". */
  cta: string;
  /** Optional second link, e.g. invertebrates next to fish. */
  extra?: { label: string; href: string };
};

/** Fixed pseudo-random positions so server and client render the same specks. */
const SNOW = Array.from({ length: 30 }, (_, i) => ({
  left: (i * 37 + 11) % 96,
  top: (i * 53 + 7) % 100,
  size: 1.4 + ((i * 7) % 5) * 0.3,
  duration: 9 + ((i * 13) % 12),
  delay: -((i * 29) % 20),
}));

/**
 * Homepage "Depth dive" (motion 2). A tall section whose background darkens from
 * shallow blue to the abyss as you scroll, with a depth gauge (0–30 m) and marine
 * snow drifting upwards. Stops are ordered by the light corals need.
 * Only opacity and transform change. Under reduced motion the crossfade and gauge
 * still follow your own scrolling, but nothing drifts on its own.
 */
export function DepthDive({ stops }: { stops: DepthStop[] }) {
  const section = useRef<HTMLElement>(null);
  const mid = useRef<HTMLDivElement>(null);
  const deep = useRef<HTMLDivElement>(null);
  const snow = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const inView = useInView(section, 0);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = section.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const total = r.height - window.innerHeight;
      const d = depthAt(total > 0 ? -r.top / total : 0);
      if (mid.current) mid.current.style.opacity = d.mid.toFixed(3);
      if (deep.current) deep.current.style.opacity = d.deep.toFixed(3);
      if (snow.current) snow.current.style.opacity = d.snow.toFixed(3);
      if (mark.current && track.current) {
        const travel = track.current.clientHeight - mark.current.clientHeight;
        mark.current.style.transform = `translateY(${((d.metres / 30) * travel).toFixed(1)}px)`;
      }
      if (readout.current) readout.current.textContent = `${d.metres} m`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section ref={section} data-depth-dive data-paused={inView ? "false" : "true"} aria-label="Corals and marine life, by depth" className="depth-dive relative">
      <div aria-hidden className="depth-bg">
        <div className="depth-layer depth-l0" />
        <div ref={mid} className="depth-layer depth-l1" />
        <div ref={deep} className="depth-layer depth-l2" />
        <div ref={snow} className="depth-snow">
          {SNOW.map((s, i) => (
            <i key={i} style={{ left: `${s.left}%`, top: `${s.top}%`, width: s.size, height: s.size, animationDuration: `${s.duration}s`, animationDelay: `${s.delay}s` }} />
          ))}
        </div>
        <div className="depth-gauge">
          <div ref={track} className="depth-track">
            <span ref={mark} className="depth-mark" />
          </div>
          <span ref={readout} data-depth-readout className="depth-readout">
            0 m
          </span>
        </div>
      </div>

      <div className="depth-stops relative z-10">
        {stops.map((s) => (
          <div key={s.title} className="container-wide flex min-h-[88dvh] items-center py-16 pr-20 md:pr-28">
            <div className="grid w-full items-center gap-8 md:grid-cols-[1fr_minmax(0,420px)] md:gap-16">
              <div>
                <p className="eyebrow !text-accent">
                  {s.depth} · {s.light}
                </p>
                <h2 className="t-section mt-3">{s.title}</h2>
                <p className="t-sub mt-4 max-w-[36ch] text-fg">{s.line}</p>
                <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
                  <Link href={s.href} className="text-[17px] font-medium text-fg underline decoration-accent/70 underline-offset-4 hover:decoration-accent">
                    {s.cta}
                  </Link>
                  {s.extra && (
                    <Link href={s.extra.href} className="text-[17px] font-medium text-fg underline decoration-accent/70 underline-offset-4 hover:decoration-accent">
                      {s.extra.label}
                    </Link>
                  )}
                </div>
              </div>
              <Link href={s.href} className="block overflow-hidden rounded-[10px] border border-line max-md:max-w-[320px]" tabIndex={-1} aria-hidden>
                <Photo src={s.photo} alt="" ratio="4 / 5" sizes="(min-width: 768px) 420px, 80vw" />
              </Link>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
