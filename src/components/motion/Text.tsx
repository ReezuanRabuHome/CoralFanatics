"use client";

/**
 * Word-by-word headline motion. Screen readers get the plain text; the animated
 * word spans are hidden from them.
 *  - <WordsIn>: words rise into place on page load (hero, page titles).
 *  - <RevealText>: words rise into place when scrolled into view.
 */
import { useEffect, useRef } from "react";

function Words({ text }: { text: string }) {
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {text.split(" ").map((w, i, all) => (
          <span key={i}>
            <span className="word-mask">
              <span className="word" style={{ "--i": i } as React.CSSProperties}>{w}</span>
            </span>
            {i < all.length - 1 ? " " : ""}
          </span>
        ))}
      </span>
    </>
  );
}

export function WordsIn({ text, delay = 0 }: { text: string; delay?: number }) {
  return (
    <span className="words-in" style={{ "--d": `${delay}ms` } as React.CSSProperties}>
      <Words text={text} />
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
      <Words text={text} />
    </Tag>
  );
}
