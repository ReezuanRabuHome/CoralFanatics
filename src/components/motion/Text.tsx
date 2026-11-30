"use client";

/**
 * Headline motion, rev 4: the whole headline rises once from behind a clip,
 * with no word-by-word stagger (the per-word fill read as Apple).
 *  - <WordsIn>: rises on page load (page titles).
 *  - <RevealText>: rises when scrolled into view.
 * Both are static under prefers-reduced-motion (CSS in globals.css).
 */
import { useEffect, useRef } from "react";

function Line({ text }: { text: string }) {
  return (
    <span className="line-mask">
      <span className="line-in">{text}</span>
    </span>
  );
}

export function WordsIn({ text, delay = 0 }: { text: string; delay?: number }) {
  return (
    <span className="words-in" style={{ "--d": `${delay}ms` } as React.CSSProperties}>
      <Line text={text} />
    </span>
  );
}

export function RevealText({ text, as: Tag = "h2", className = "" }: { text: string; as?: "h1" | "h2" | "h3" | "p"; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          el.dataset.shown = "true";
          io.disconnect();
        }
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <Tag ref={ref as never} className={`reveal-words ${className}`}>
      <Line text={text} />
    </Tag>
  );
}
