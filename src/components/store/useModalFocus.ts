"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * The control the shopper last used: the element that last took focus, or the button or link last clicked. Safari
 * (macOS and iOS) doesn't focus a button on a mouse click or tap, and a button that disables itself as it is pressed
 * (a coral's quick add becomes "in your bag") drops focus to the page body: either way, when the panel opens with
 * focus on the body, this is the opener. The click is caught before the page's own handler runs (capture phase).
 */
let lastUsed: HTMLElement | null = null;
let tracking = false;
function trackFocus() {
  if (tracking || typeof document === "undefined") return;
  tracking = true;
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement && e.target !== document.body) lastUsed = e.target;
  });
  document.addEventListener(
    "click",
    (e) => {
      const control = e.target instanceof Element ? e.target.closest<HTMLElement>("button, a[href], [role='button'], summary") : null;
      if (control) lastUsed = control;
    },
    true,
  );
}

/**
 * Focus handling for a modal panel (the bag drawer, the coral filter sheet). While `open`: the opener is
 * remembered and focus moves to the panel, Tab and Shift+Tab wrap inside it, focus that strays outside is pulled
 * back, Escape calls `onClose`, and the page behind doesn't scroll. The opener is the focused element, or, with focus
 * on the page body (Safari's clicks, a button that disabled itself), the control last used. On close, focus returns
 * to the opener if it can still take it; when the opener went away or became disabled (a coral's quick add or Add to
 * bag turns into "in your bag"), it goes to the card's own link, else to the header's bag button (returnTarget). With
 * no opener known at all, focus is left where it is. The panel needs `tabIndex={-1}`.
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
    const opener = active && active !== document.body ? active : lastUsed;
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
      if (opener) returnTarget(opener)?.focus({ preventScroll: true });
    };
  }, [open, panel]);
}

const canFocus = (el: HTMLElement | null | undefined): boolean => !!el && el.isConnected && !el.matches(":disabled") && el.getClientRects().length > 0;

/**
 * Where focus goes when the panel closes: the opener if it can still take focus; else, for an opener on a shop card
 * ([data-card]), that card's link; else the header's bag button. Null when none of them can take focus.
 */
export function returnTarget(opener: HTMLElement | null): HTMLElement | null {
  if (opener && canFocus(opener)) return opener;
  const cardLink = opener?.isConnected ? opener.closest("[data-card]")?.querySelector<HTMLElement>("a[href]") : null;
  if (cardLink && canFocus(cardLink)) return cardLink;
  const bag = document.querySelector<HTMLElement>("[data-bag-icon]");
  return bag && canFocus(bag) ? bag : null;
}
