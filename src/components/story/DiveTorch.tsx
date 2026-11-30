"use client";

import { useEffect, useRef } from "react";
import { Photo } from "@/components/Photo";
import { useInView, useReducedMotion } from "@/lib/motion";

const EASE = 0.12;
const IDLE_MS = 1500;

/**
 * "Dive torch" (motion 6), used once, on the Our Story page. The section is dark
 * and the pointer works like a torch on a night dive, revealing the coral through
 * a circular clip-path; with no pointer it sweeps on its own. The loop runs only
 * while the section is on screen. Never used on product photos: shoppers must
 * always see the whole piece. Under reduced motion the whole photo is shown.
 */
export function DiveTorch({ src, alt, title, caption }: { src: string; alt: string; title: string; caption: string }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, 0.2);
  const reduced = useReducedMotion();
  const target = useRef({ x: 0.62, y: 0.48, at: 0 });
  const pos = useRef({ x: 0.62, y: 0.48 });

  useEffect(() => {
    const el = ref.current;
    if (!el || reduced) return;
    el.dataset.live = "true";
    const draw = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const r = Math.min(w, h) * 0.36;
      el.style.setProperty("--x", `${(pos.current.x * 100).toFixed(2)}%`);
      el.style.setProperty("--y", `${(pos.current.y * 100).toFixed(2)}%`);
      el.style.setProperty("--r", `${r.toFixed(1)}px`);
      el.style.setProperty("--d", `${(r * 2).toFixed(1)}px`);
      el.style.setProperty("--tx", `${(pos.current.x * w - r).toFixed(1)}px`);
      el.style.setProperty("--ty", `${(pos.current.y * h - r).toFixed(1)}px`);
    };
    const move = (e: PointerEvent) => {
      const b = el.getBoundingClientRect();
      target.current = { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height, at: performance.now() };
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", move);
    window.addEventListener("resize", draw);
    draw();

    let frame = 0;
    if (inView) {
      const tick = (t: number) => {
        if (t - target.current.at > IDLE_MS) {
          target.current.x = 0.5 + 0.32 * Math.sin(t / 1900);
          target.current.y = 0.5 + 0.22 * Math.sin(t / 1300);
        }
        pos.current.x += (target.current.x - pos.current.x) * EASE;
        pos.current.y += (target.current.y - pos.current.y) * EASE;
        draw();
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerdown", move);
      window.removeEventListener("resize", draw);
      delete el.dataset.live;
    };
  }, [inView, reduced]);

  return (
    <section ref={ref} data-torch data-reduced={reduced ? "true" : "false"} className="torch relative overflow-hidden bg-[#06102a]">
      <div className="torch-photo absolute inset-0">
        <Photo src={src} alt={alt} ratio="auto" className="h-full !bg-transparent" sizes="100vw" />
      </div>
      <span aria-hidden className="torch-ring" />
      <div className="container-wide pointer-events-none relative flex min-h-[70dvh] items-end py-12 md:min-h-[78dvh]">
        {/* A solid panel, not a tint over the photo: the text stays readable wherever the torch is. */}
        <div data-torch-text className="max-w-[640px] rounded-[10px] border border-line bg-surface p-6 md:p-8">
          <h2 className="t-section">{title}</h2>
          <p className="eyebrow mt-4">{caption}</p>
        </div>
      </div>
    </section>
  );
}
