"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * The element that last had focus. A button that disables itself as it is pressed (a coral's quick add becomes "in
 * your bag") drops focus to the page body before the drawer opens: that button is then the opener.
 */
let lastFocused: HTMLElement | null = null;
let tracking = false;
function trackFocus() {
  if (tracking || typeof document === "undefined") return;
  tracking = true;
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement && e.target !== document.body) lastFocused = e.target;
  });
}

/**
 * Focus handling for a modal panel (the bag drawer, the coral filter sheet). While `open`: the opener is
 * remembered and focus moves to the panel, Tab and Shift+Tab wrap inside it, focus that strays outside is pulled
 * back, Escape calls `onClose`, and the page behind doesn't scroll. On close, focus returns to the opener if it can
 * still take it; when the opener went away or became disabled (a coral's quick add or Add to bag turns into "in your
 * bag"), it goes to the card's own link, else to the header's bag button (returnTarget). The panel needs
 * `tabIndex={-1}`.
 */
export function useModalFocus(open: boolean, panel: RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(trackFocus, []);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const opener = active && active !== document.body ? active : lastFocused?.matches(":disabled") ? lastFocused : null;
    panel.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close.current();
        return;
      }
      const el = panel.current;
      if (e.key !== "Tab" || !el) return;
      const focusable = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        e.preventDefault();
        el.focus();
        return;
      }
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === el || !el.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !el.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    // Focus that lands outside the panel (a click on the page behind, a script) goes back in.
    const onFocusIn = (e: FocusEvent) => {
      const el = panel.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) el.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      document.body.style.overflow = "";
      returnTarget(opener)?.focus({ preventScroll: true });
    };
  }, [open, panel]);
}

const canFocus = (el: HTMLElement | null | undefined): boolean => !!el && el.isConnected && !el.matches(":disabled") && el.getClientRects().length > 0;

/**
 * Where focus goes when the panel closes: the opener if it can still take focus; else, for an opener on a shop card
 * ([data-card]), that card's link; else the header's bag button. Null leaves focus where it is.
 */
export function returnTarget(opener: HTMLElement | null): HTMLElement | null {
  if (opener && canFocus(opener)) return opener;
  const cardLink = opener?.isConnected ? opener.closest("[data-card]")?.querySelector<HTMLElement>("a[href]") : null;
  if (cardLink && canFocus(cardLink)) return cardLink;
  const bag = document.querySelector<HTMLElement>("[data-bag-icon]");
  return bag && canFocus(bag) ? bag : null;
}
