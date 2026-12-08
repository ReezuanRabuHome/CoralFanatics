/**
 * The add-to-bag moment (livelier look, part E). One place for both ways in (a card's quick add, the item page's
 * Add to bag):
 *
 * - `flyToBag`: a plain copy of the item's photo (the same image, same crop, never filtered or tinted) flies from
 *   where the photo is to the header's bag icon, then is removed. Transform and opacity only, Web Animations API.
 * - `bagLanded`: a few bubbles rise from the bag icon, then are removed.
 *
 * The bag itself changes at once; only the drawer waits for the landing (bag.tsx). Under reduced motion, with no
 * photo, or with the photo off screen, nothing flies and no bubbles rise. Every element made here is fixed, ignores
 * the pointer and is hidden from screen readers.
 */

/** How long the flight takes. The bag opens shortly after it lands. */
export const FLIGHT_MS = 480;
/** Between the landing (bubbles, the count's pop) and the drawer sliding in. */
export const LANDED_PAUSE_MS = 180;
/** Above the header (z-50), below the bag drawer (z-[60]), so the drawer slides over the bubbles. */
const LAYER = "55";

const reduced = () => typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function bagIcon(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>("[data-bag-icon]");
  const r = el?.getBoundingClientRect();
  return el && r && r.width > 0 && r.height > 0 ? el : null;
}

const shown = (img: HTMLImageElement | null | undefined): img is HTMLImageElement => !!img && img.complete && img.naturalWidth > 0;

/**
 * The photo to fly for `from`: on a card ([data-card]) its second photo when that is the one showing, else its main
 * photo; anywhere else the first photo inside `from`.
 */
export function photoIn(from: Element | null | undefined): HTMLImageElement | null {
  if (!from) return null;
  const second = from.querySelector<HTMLImageElement>("[data-second-photo] img");
  const layer = second?.closest<HTMLElement>("[data-second-photo]");
  if (shown(second) && layer && parseFloat(getComputedStyle(layer).opacity) > 0.5) return second;
  const first = [...from.querySelectorAll<HTMLImageElement>("img")].find((i) => !i.closest("[data-second-photo]"));
  return shown(first) ? first : null;
}

/** Share of the rect that is on screen (below the fixed header), 0 to 1. */
function onScreen(r: DOMRect): number {
  const top = Math.max(r.top, document.querySelector("[data-site-header]")?.getBoundingClientRect().bottom ?? 0);
  const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, window.innerHeight) - top;
  return w > 0 && h > 0 ? (w * h) / (r.width * r.height) : 0;
}

/**
 * Starts the flight from the photo in `from` to the bag icon. Returns the milliseconds until it lands, or 0 when
 * nothing flies (reduced motion, no photo, photo mostly off screen, no bag icon, no Web Animations).
 */
export function flyToBag(from: Element | null | undefined): number {
  if (reduced()) return 0;
  const img = photoIn(from);
  const icon = bagIcon();
  if (!img || !icon || typeof img.animate !== "function") return 0;
  // The photo's frame, not the image: on a hovered card the image is scaled inside a frame that crops it.
  const frame = img.parentElement?.closest("div") ?? img;
  const a = frame.getBoundingClientRect();
  if (a.width < 8 || a.height < 8 || onScreen(a) < 0.3) return 0;
  const t = icon.getBoundingClientRect();
  const look = getComputedStyle(img);

  const copy = document.createElement("img");
  copy.src = img.currentSrc || img.src; // already loaded: no second download
  copy.alt = "";
  copy.setAttribute("aria-hidden", "true");
  copy.dataset.bagFlight = "";
  copy.decoding = "sync";
  Object.assign(copy.style, {
    position: "fixed",
    left: `${a.left}px`,
    top: `${a.top}px`,
    width: `${a.width}px`,
    height: `${a.height}px`,
    margin: "0",
    objectFit: look.objectFit,
    objectPosition: look.objectPosition,
    borderRadius: "8px",
    pointerEvents: "none",
    zIndex: LAYER,
    willChange: "transform, opacity",
  });
  document.body.appendChild(copy);

  const dx = t.left + t.width / 2 - (a.left + a.width / 2);
  const dy = t.top + t.height / 2 - (a.top + a.height / 2);
  const end = Math.min(1, 22 / Math.max(a.width, a.height));
  const flight = copy.animate(
    [
      { transform: "translate(0, 0) scale(1)", opacity: 1 },
      { transform: `translate(${dx * 0.55}px, ${dy * 0.4}px) scale(${Math.max(end, 0.45)})`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(${end})`, opacity: 0.25 },
    ],
    { duration: FLIGHT_MS, easing: "cubic-bezier(0.45, 0, 0.55, 1)", fill: "forwards" },
  );
  const done = () => copy.remove();
  flight.onfinish = done;
  flight.oncancel = done;
  window.setTimeout(done, FLIGHT_MS + 400); // in case the animation never finishes (tab hidden)
  return FLIGHT_MS;
}

/** A few bubbles rise from the bag icon. Nothing under reduced motion. */
export function bagLanded(): void {
  if (reduced()) return;
  const icon = bagIcon();
  if (!icon || typeof icon.animate !== "function") return;
  const t = icon.getBoundingClientRect();
  const x = t.left + t.width / 2;
  const y = t.top + t.height / 2;
  for (let i = 0; i < 6; i++) {
    const size = 5 + Math.round(Math.random() * 4);
    const b = document.createElement("span");
    b.setAttribute("aria-hidden", "true");
    b.dataset.bagBubble = "";
    Object.assign(b.style, {
      position: "fixed",
      left: `${x - size / 2}px`,
      top: `${y - size / 2}px`,
      width: `${size}px`,
      height: `${size}px`,
      borderRadius: "9999px",
      border: "1.5px solid var(--color-link)",
      pointerEvents: "none",
      zIndex: LAYER,
    });
    document.body.appendChild(b);
    const drift = (i - 2.5) * 7 + (Math.random() * 8 - 4);
    const rise = 22 + Math.random() * 26;
    const anim = b.animate(
      [
        { transform: "translate(0, 0) scale(0.5)", opacity: 0 },
        { transform: `translate(${drift * 0.3}px, ${-rise * 0.25}px) scale(1)`, opacity: 0.95, offset: 0.2 },
        { transform: `translate(${drift}px, ${-rise}px) scale(0.7)`, opacity: 0 },
      ],
      { duration: 700 + Math.random() * 250, delay: i * 45, easing: "cubic-bezier(0.2, 0.7, 0.4, 1)", fill: "both" },
    );
    const done = () => b.remove();
    anim.onfinish = done;
    anim.oncancel = done;
    window.setTimeout(done, 1400);
  }
}
