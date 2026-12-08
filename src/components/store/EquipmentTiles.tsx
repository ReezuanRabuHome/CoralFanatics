"use client";

/**
 * Equipment tiles with small drawn icons (livelier look, parts C and G): one link per equipment type, each with an icon
 * picked from its name (equipmentIconFor). The icon moves while the tile is hovered or has keyboard focus, and on touch
 * screens while the tile is on screen; it stops off screen and stays still under reduced motion. The icons are
 * category signs, not product photos, and are hidden from screen readers. Styles: .eq-tile in globals.css.
 */
import Link from "next/link";
import { useRef } from "react";
import { equipmentIconFor, type EquipmentIconKind } from "@/lib/equipment-icon";
import { useInView, useMediaQuery, useReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/cn";

export type EquipmentTileLink = { label: string; href: string };

export function EquipmentTile({ label, href, scroll, className }: EquipmentTileLink & { scroll?: boolean; className?: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const touch = useMediaQuery("(hover: none)");
  const reduced = useReducedMotion();
  const inView = useInView(ref, 0.6);
  return (
    <Link
      ref={ref}
      href={href}
      scroll={scroll}
      data-equipment-tile=""
      data-live={touch && !reduced && inView ? "true" : undefined}
      className={cn("eq-tile", className)}
    >
      <EquipmentIcon kind={equipmentIconFor(label)} />
      <span className="eq-tile-label">{label}</span>
    </Link>
  );
}

/** The drawn icons: 56×56 line drawings in currentColor, with the moving part in the link blue. */
export function EquipmentIcon({ kind }: { kind: EquipmentIconKind }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 56 56"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="eq-icon"
      data-icon={kind}
    >
      {kind === "pump" && (
        <>
          <circle cx="28" cy="28" r="18" />
          <g className="eq-spin">
            <path d="M28 28V14M28 28l12 7M28 28l-12 7" className="eq-hi" />
          </g>
          <circle cx="28" cy="28" r="3" fill="currentColor" />
        </>
      )}
      {kind === "light" && (
        <>
          <rect x="8" y="10" width="40" height="8" />
          <g className="eq-beam">
            <path d="M15 22l-5 22M28 22v24M41 22l5 22" className="eq-hi" />
          </g>
        </>
      )}
      {kind === "bubbles" && (
        <>
          <rect x="14" y="10" width="28" height="38" rx="5" />
          <circle cx="24" cy="40" r="2.5" className="eq-hi eq-bubble" />
          <circle cx="31" cy="42" r="2" className="eq-hi eq-bubble" />
          <circle cx="28" cy="37" r="1.6" className="eq-hi eq-bubble" />
        </>
      )}
      {kind === "drop" && (
        <>
          <path d="M22 8h12M24 8v34a4 4 0 0 0 8 0V8" />
          <path d="M25 34h6" />
          <path d="M28 12c2 3 3 4 0 6-3-2-2-3 0-6z" className="eq-drop" />
        </>
      )}
      {kind === "generic" && (
        <>
          <path d="M12 24h32v22H12z" />
          <path d="M23 32h10" />
          <path d="M10 16h36v8H10z" className="eq-lid eq-hi" />
        </>
      )}
    </svg>
  );
}
