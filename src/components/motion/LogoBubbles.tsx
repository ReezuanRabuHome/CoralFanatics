"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/brand/Badge";
import { useReducedMotion } from "@/lib/motion";

const PLAY_MS = 2400;

/**
 * The circular logo, linking home and releasing a few bubbles when pointed at,
 * focused or tapped (motion 8, "Logo bubbles"). Used in the footer and on the 404 page.
 * Under reduced motion nothing plays.
 */
export function LogoBubbles({ size }: { size: number }) {
  const reduced = useReducedMotion();
  const [playing, setPlaying] = useState(false);
  const [run, setRun] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const play = () => {
    if (reduced) return;
    if (timer.current) clearTimeout(timer.current);
    setRun((n) => n + 1); // remounts the bubbles so the animation restarts
    setPlaying(true);
    timer.current = setTimeout(() => setPlaying(false), PLAY_MS);
  };

  return (
    <Link
      href="/"
      data-logo-bubbles
      data-playing={playing ? "true" : "false"}
      aria-label="Coral Fanatics home"
      onMouseEnter={play}
      onFocus={play}
      onTouchStart={play}
      className="logo-bubbles relative inline-block shrink-0 rounded-full"
      style={{ width: size, "--rise": `${size}px` } as React.CSSProperties}
    >
      <Badge size={size} href={null} />
      <span key={run} aria-hidden className="pointer-events-none absolute inset-0">
        <i />
        <i />
        <i />
        <i />
      </span>
    </Link>
  );
}
