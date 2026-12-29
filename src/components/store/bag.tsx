"use client";

/**
 * The shop bag. The browser keeps only what is being bought (coral codes, size ids and quantities) in
 * localStorage under `cf-bag-v1`; titles, prices, stock limits and photos come from the server
 * (POST /api/bag/resolve), which also drops what can no longer be bought. Prices are never kept or
 * trusted here. The real cart (Phase 5) is server-side with a cookie token.
 *
 * If the server can't be reached (or says too many requests), the bag keeps its lines, shows the lines it
 * last resolved and offers a retry. It never empties or rewrites what is stored because of that.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { X, Minus, Plus, Check } from "lucide-react";
import { formatPrice } from "@/lib/money";
import { StorePhoto } from "@/components/store/StorePhoto";
import { useModalFocus } from "@/components/store/useModalFocus";
import { bagLanded, flyToBag, LANDED_PAUSE_MS } from "@/components/store/fly-to-bag";
import { lineKey, MAX_LINE_QTY, parseBagLines, type BagLine, type BagResolution, type ResolvedLine } from "@/modules/storefront/bag-lines";

export type { BagLine, ResolvedLine };
export { lineKey };

type Status = "idle" | "loading" | "error";

interface BagCtx {
  lines: ResolvedLine[];
  count: number;
  subtotalCents: number;
  containsLivestock: boolean;
  /** The bag holds a pre-order: its wait (the first one's), so the whole order is ready when it arrives. Null otherwise. */
  preOrderWait: string | null;
  open: boolean;
  setOpen: (v: boolean) => void;
  /**
   * Adds a line. `from` is the element holding the item's photo (a card, the page's gallery): when given, the photo
   * flies to the bag icon first (fly-to-bag.ts). The bag changes at once either way; only the drawer waits.
   */
  add: (line: BagLine, from?: Element | null) => void;
  setQty: (key: string, qty: number) => void;
  remove: (key: string) => void;
  clear: () => void;
  has: (key: string) => boolean;
  /** Short message shown in the drawer, e.g. when a quantity was capped at stock or an item was removed. */
  notice: string | null;
  /** Increments on every add, as the item reaches the bag (after the flight, if any), so the bag count can pop. */
  addedTick: number;
  /** False until the stored bag has been read and checked with the server once. */
  ready: boolean;
  status: Status;
  /** Asks the server again (prices, stock, what can still be bought). */
  refresh: () => void;
}

const Ctx = createContext<BagCtx | null>(null);
const STORAGE_KEY = "cf-bag-v1";
/** The prototype bag of Phases 1 to 3: its lines can't be trusted any more, so it is deleted. */
const OLD_STORAGE_KEY = "cf-prototype-bag";

export const REMOVED_NOTE = (n: number) =>
  n === 1 ? "1 item is no longer available and was removed." : `${n} items are no longer available and were removed.`;
const cappedNote = (l: { title: string; maxQty: number }) => `We only have ${l.maxQty} of ${l.title}, so your bag now holds ${l.maxQty}.`;

const qtyOf = (l: BagLine) => (l.kind === "variant" ? l.qty : 1);

export function BagProvider({ children }: { children: React.ReactNode }) {
  const [raw, setRaw] = useState<BagLine[]>([]);
  const [resolved, setResolved] = useState<ResolvedLine[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [ready, setReady] = useState(false);
  const [open, setOpenState] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [addedTick, setAddedTick] = useState(0);
  /** The add-to-bag moment's timers (landing, then the drawer). A new add, a page change or unmount clears them. */
  const moment = useRef<number[]>([]);
  /**
   * The line whose moment is under way (its key), until the drawer opens. While it is set, another add of the same line
   * is a repeat tap (the drawer that used to block it is not open yet) and is ignored.
   */
  const pending = useRef<string | null>(null);
  /** Counts the drawer's closings, so a moment can tell that the shopper opened and closed the bag while it ran. */
  const closings = useRef(0);
  const pathname = usePathname();

  // Latest bag contents, readable synchronously inside callbacks.
  const rawRef = useRef(raw);
  const resolvedRef = useRef(resolved);
  const request = useRef(0);
  const inflight = useRef(false);
  /** True once the stored bag has been read. A child's effects run before this provider's, so a page can ask early. */
  const loaded = useRef(false);

  /** Keeps the lines in state and in storage. Only the shopper's own changes, and the server's removals, come through here. */
  const commit = useCallback((next: BagLine[]) => {
    rawRef.current = next;
    setRaw(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable: the bag lasts until the page closes */
    }
  }, []);

  /** Closing the drawer clears its note. */
  const setOpen = useCallback((v: boolean) => {
    setOpenState(v);
    if (!v) {
      closings.current++;
      setNotice(null);
    }
  }, []);

  /** Ends a moment under way without opening the drawer. */
  const endMoment = useCallback(() => {
    moment.current.forEach((t) => window.clearTimeout(t));
    moment.current = [];
    pending.current = null;
  }, []);

  const refresh = useCallback(
    async (lines: BagLine[] = rawRef.current) => {
      if (!loaded.current) return; // the stored bag isn't read yet: the first read resolves it
      if (lines.length === 0) {
        resolvedRef.current = [];
        setResolved([]);
        setStatus("idle");
        setReady(true);
        return;
      }
      const id = ++request.current;
      inflight.current = true;
      setStatus("loading");
      try {
        const res = await fetch("/api/bag/resolve", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lines }),
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`bag ${res.status}`);
        const data = (await res.json()) as BagResolution;
        if (!Array.isArray(data.lines)) throw new Error("bag: unexpected answer");
        if (id !== request.current) return; // a newer request is on its way
        // What the shopper changed while this was in flight wins: quantities (within stock) and removals.
        const now = new Map(rawRef.current.map((l) => [lineKey(l), l]));
        const kept = data.lines
          .filter((l) => now.has(l.key))
          .map((l) => ({ ...l, qty: l.kind === "variant" ? Math.min(qtyOf(now.get(l.key)!), l.maxQty) : 1 }));
        resolvedRef.current = kept;
        setResolved(kept);
        // The server's removals and caps become the bag.
        commit(
          kept.map((l): BagLine =>
            l.kind === "specimen" ? { kind: "specimen", code: l.key.slice(2) } : { kind: "variant", variantId: l.key.slice(2), qty: l.qty },
          ),
        );
        // Say what this answer found new, measured against the bag as it is now (not as it was sent): a line the
        // shopper removed meanwhile is not "removed", and a quantity already lowered on screen is not lowered again.
        const answered = new Set(data.lines.map((l) => l.key));
        const removed = [...now.keys()].filter((k) => !answered.has(k)).length;
        const lowered = data.lines.filter((l) => l.kind === "variant" && l.maxQty < qtyOf(now.get(l.key) ?? { kind: "specimen", code: "" }));
        const notes = [
          removed > 0 ? REMOVED_NOTE(removed) : null,
          lowered.length === 1 ? cappedNote(lowered[0]!) : lowered.length > 1 ? `${lowered.length} items were lowered to what we have in stock.` : null,
        ].filter(Boolean);
        // Nothing new: leave the note that is showing. It goes when the shopper acts or closes the drawer.
        if (notes.length) setNotice(notes.join(" "));
        setStatus("idle");
      } catch {
        if (id === request.current) setStatus("error"); // keep the lines and what was last resolved
      } finally {
        if (id === request.current) {
          inflight.current = false;
          setReady(true);
        }
      }
    },
    [commit],
  );

  useEffect(() => {
    let lines: BagLine[] = [];
    try {
      localStorage.removeItem(OLD_STORAGE_KEY); // whatever it holds, even if it isn't valid JSON
    } catch {
      /* storage unavailable */
    }
    try {
      lines = parseBagLines(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]"));
    } catch {
      /* storage unavailable or not valid: the bag starts empty */
    }
    rawRef.current = lines;
    loaded.current = true;
    // The saved bag lives in this browser's storage, which the server never sees: reading it once after hydration and
    // putting it into state is the one way to render the same HTML on the server and the first client render.
    // (A lazy useState initialiser would read it during hydration and mismatch the server's empty bag.)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from localStorage once after mount
    setRaw(lines);
    void refresh(lines);
  }, [refresh]);

  // Prices and stock move: look again whenever the drawer opens (unless a request is already on its way).
  useEffect(() => {
    if (open && rawRef.current.length > 0 && !inflight.current) void refresh();
  }, [open, refresh]);

  // On another page, a moment from the last one doesn't open the drawer over it (and none outlives the provider).
  useEffect(() => endMoment, [pathname, endMoment]);

  /**
   * The add-to-bag moment: the photo flies to the bag icon, bubbles rise there and the count pops, then the drawer
   * opens (the drawer covers the icon on phones, so it waits for the landing). With nothing to fly (reduced motion,
   * no photo on screen), the count changes and the drawer opens at once, as before. If the shopper opens and closes
   * the bag while the photo flies, the drawer stays closed.
   */
  const reachBag = useCallback(
    (key: string, from?: Element | null) => {
      endMoment();
      const land = () => {
        bagLanded();
        setAddedTick((t) => t + 1);
      };
      const ms = flyToBag(from);
      if (ms === 0) {
        land();
        setOpen(true);
        return;
      }
      pending.current = key;
      const closed = closings.current;
      moment.current = [
        window.setTimeout(land, ms),
        window.setTimeout(() => {
          pending.current = null;
          if (closings.current === closed) setOpen(true);
        }, ms + LANDED_PAUSE_MS),
      ];
    },
    [setOpen, endMoment],
  );

  const add = useCallback(
    (line: BagLine, from?: Element | null) => {
      const prev = rawRef.current;
      const k = lineKey(line);
      // A second tap on the same button before the drawer opens (a double tap): the first tap's add stands.
      if (pending.current === k) return;
      const existing = prev.find((p) => lineKey(p) === k);
      reachBag(k, from);
      if (line.kind === "specimen") {
        // A unique coral can only be in the bag once.
        if (!existing) {
          setNotice(null);
          commit([...prev, line]);
          void refresh(rawRef.current);
        }
        return;
      }
      if (existing?.kind === "variant") {
        // A size already in the bag: its limit is known, so the cap is applied now.
        const shown = resolvedRef.current.find((l) => l.key === k);
        const wanted = existing.qty + line.qty;
        const qty = shown ? Math.min(wanted, shown.maxQty) : Math.min(wanted, MAX_LINE_QTY);
        setNotice(shown && wanted > shown.maxQty ? cappedNote(shown) : null);
        commit(prev.map((p) => (lineKey(p) === k ? { ...p, qty } : p)));
        setResolved((r) => (resolvedRef.current = r.map((l) => (l.key === k ? { ...l, qty } : l))));
        return;
      }
      setNotice(null);
      commit([...prev, line]);
      void refresh(rawRef.current);
    },
    [commit, refresh, reachBag],
  );

  const clear = useCallback(() => {
    commit([]);
    resolvedRef.current = [];
    setResolved([]);
    setNotice(null);
    setStatus("idle");
  }, [commit]);

  const setQty = useCallback(
    (key: string, qty: number) => {
      const shown = resolvedRef.current.find((l) => l.key === key);
      const n = Math.max(1, Math.min(qty, shown?.maxQty ?? MAX_LINE_QTY));
      setNotice(null);
      commit(rawRef.current.map((p) => (lineKey(p) === key && p.kind === "variant" ? { ...p, qty: n } : p)));
      setResolved((r) => (resolvedRef.current = r.map((l) => (l.key === key ? { ...l, qty: n } : l))));
    },
    [commit],
  );
  const remove = useCallback(
    (key: string) => {
      setNotice(null);
      commit(rawRef.current.filter((p) => lineKey(p) !== key));
      setResolved((r) => (resolvedRef.current = r.filter((l) => l.key !== key)));
      if (rawRef.current.length === 0) setStatus("idle");
    },
    [commit],
  );

  const reload = useCallback(() => void refresh(), [refresh]);

  const value = useMemo<BagCtx>(() => {
    const inBag = new Set(raw.map(lineKey));
    const lines = resolved.filter((l) => inBag.has(l.key));
    const shown = new Map(lines.map((l) => [l.key, l.qty]));
    return {
      lines,
      // Lines not looked up yet still count, so the bag icon is right straight away.
      count: raw.reduce((n, l) => n + (shown.get(lineKey(l)) ?? qtyOf(l)), 0),
      subtotalCents: lines.reduce((n, l) => n + l.unitCents * l.qty, 0),
      containsLivestock: lines.some((l) => l.isLivestock),
      preOrderWait: lines.find((l) => l.preOrderWait)?.preOrderWait ?? null,
      open,
      setOpen,
      add,
      setQty,
      remove,
      clear,
      notice,
      addedTick,
      ready,
      status,
      refresh: reload,
      has: (key) => inBag.has(key),
    };
  }, [raw, resolved, open, setOpen, add, setQty, remove, clear, notice, addedTick, ready, status, reload]);

  return (
    <Ctx.Provider value={value}>
      {children}
      <BagDrawer />
    </Ctx.Provider>
  );
}

export function useBag(): BagCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useBag must be used inside BagProvider");
  return c;
}

export function QtyStepper({ value, max, onChange, size = "md" }: { value: number; max: number; onChange: (n: number) => void; size?: "sm" | "md" }) {
  const h = size === "sm" ? "h-8" : "h-11";
  return (
    <div className={`inline-flex ${h} items-center rounded-full border border-line bg-surface-2`}>
      <button
        type="button"
        aria-label="Decrease quantity"
        className={`grid ${h} aspect-square place-items-center rounded-full hover:bg-surface-3 disabled:opacity-30`}
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
      >
        <Minus className="size-3.5" />
      </button>
      <span className="tabular min-w-6 text-center text-sm font-semibold" aria-live="polite">
        {value}
      </span>
      <button
        type="button"
        aria-label="Increase quantity"
        className={`grid ${h} aspect-square place-items-center rounded-full hover:bg-surface-3 disabled:opacity-30`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}

function BagDrawer() {
  const { lines, open, setOpen, subtotalCents, preOrderWait, setQty, remove, notice, status, count, refresh } = useBag();
  // Lines added or kept that the server hasn't answered for yet.
  const waiting = status === "loading" && count > lines.reduce((n, l) => n + l.qty, 0);
  const failed = status === "error";

  const panel = useRef<HTMLElement>(null);

  // A modal: focus moves into the bag, Tab stays inside it, Escape closes it, and focus goes back to what opened it.
  useModalFocus(open, panel, () => setOpen(false));

  return (
    // Closed, the drawer is out of the tab order and hidden from screen readers (inert), so nothing focusable hides behind aria-hidden.
    <div className={`fixed inset-0 z-[60] ${open ? "" : "pointer-events-none"}`} aria-hidden={!open} inert={!open}>
      <div className={`absolute inset-0 bg-black/55 transition-opacity duration-250 ${open ? "opacity-100" : "opacity-0"}`} onClick={() => setOpen(false)} />
      <aside
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Your bag"
        className={`absolute top-0 right-0 flex h-full w-full max-w-[420px] flex-col bg-surface-2 shadow-2xl outline-none transition-transform duration-250 ease-[var(--ease-reef)] ${open ? "translate-x-0" : "translate-x-full"}`}
      >
        <header className="flex h-16 items-center justify-between border-b border-line px-5">
          <h2 className="t-h3">Your bag</h2>
          <button className="grid size-10 place-items-center rounded-full hover:bg-surface-3" onClick={() => setOpen(false)} aria-label="Close bag">
            <X className="size-5" />
          </button>
        </header>
        {lines.length === 0 && (waiting || (failed && count > 0)) ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
            {failed ? (
              <>
                <p role="status" className="text-fg-2">
                  Couldn&rsquo;t update prices. Try again.
                </p>
                <button type="button" className="btn btn-primary" onClick={refresh}>
                  Try again
                </button>
              </>
            ) : (
              <p role="status" className="text-fg-2">
                Checking your bag&hellip;
              </p>
            )}
          </div>
        ) : lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
            {notice && (
              <p role="status" className="rounded-xl bg-warn/15 px-4 py-3 text-[14px] text-warn">
                {notice}
              </p>
            )}
            <p className="text-fg-2">Your bag is empty.</p>
            <Link href="/new-arrivals" className="btn btn-primary" onClick={() => setOpen(false)}>
              See new arrivals
            </Link>
          </div>
        ) : (
          <>
            {failed && (
              <p role="status" className="mx-5 mt-4 flex items-center justify-between gap-3 rounded-xl bg-warn/15 px-4 py-3 text-[14px] text-warn">
                <span>Couldn&rsquo;t update prices. Try again.</span>
                <button type="button" className="font-semibold underline underline-offset-4" onClick={refresh}>
                  Try again
                </button>
              </p>
            )}
            {waiting && (
              <p role="status" className="mx-5 mt-4 rounded-xl bg-surface-3 px-4 py-3 text-[14px] text-fg-2">
                Checking your bag&hellip;
              </p>
            )}
            {notice && (
              <p role="status" className="mx-5 mt-4 rounded-xl bg-warn/15 px-4 py-3 text-[14px] text-warn">
                {notice}
              </p>
            )}
            <ul className="flex-1 divide-y divide-line overflow-y-auto px-5">
              {lines.map((l) => (
                <li key={l.key} className="flex gap-4 py-4">
                  <Link href={l.href} className="w-20 shrink-0" onClick={() => setOpen(false)}>
                    <StorePhoto photo={l.photo} alt={l.photoLabel} tone={l.kind === "specimen" ? "specimen" : "light"} compact rounded sizes="80px" />
                  </Link>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex justify-between gap-3">
                      <Link href={l.href} className="truncate font-semibold hover:underline" onClick={() => setOpen(false)}>
                        {l.title}
                      </Link>
                      <span className="tabular font-semibold">{formatPrice(l.unitCents * l.qty)}</span>
                    </div>
                    <span className={l.kind === "specimen" ? "t-id text-fg-2" : "text-sm text-fg-2"}>{l.subtitle}</span>
                    {l.preOrderWait && <span className="text-sm text-fg-2">Pre-order, {l.preOrderWait}</span>}
                    <div className="mt-auto flex items-center justify-between pt-2">
                      {l.kind === "variant" ? (
                        <QtyStepper size="sm" value={l.qty} max={l.maxQty} onChange={(n) => setQty(l.key, n)} />
                      ) : (
                        <span className="text-xs text-fg-2">Unique specimen · qty 1</span>
                      )}
                      <button className="text-sm text-fg-2 underline-offset-4 hover:underline" onClick={() => remove(l.key)}>
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <footer className="border-t border-line p-5">
              <div className="mb-1 flex justify-between text-base font-semibold">
                <span>Subtotal</span>
                <span className="tabular">{formatPrice(subtotalCents)}</span>
              </div>
              <p className="mb-4 text-sm text-fg-2">
                {preOrderWait
                  ? `This order will be ready when the pre-order item arrives (${preOrderWait}). Delivery or collection is chosen at checkout.`
                  : "Delivery or collection is chosen at checkout."}
              </p>
              <Link href="/checkout" className="btn btn-primary btn-lg w-full" onClick={() => setOpen(false)}>
                Checkout
              </Link>
              <button className="mt-2 h-11 w-full text-sm font-semibold hover:underline" onClick={() => setOpen(false)}>
                Continue shopping
              </button>
            </footer>
          </>
        )}
      </aside>
    </div>
  );
}

/** Add-to-bag button with "Added" feedback. The page's main photo (the gallery's [data-fly-source]) flies to the bag. */
export function AddToBagButton({
  line,
  disabled,
  label = "Add to bag",
  className = "btn btn-primary btn-lg w-full",
}: {
  line: BagLine;
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  const { add, has } = useBag();
  const [justAdded, setJustAdded] = useState(false);
  const inBag = line.kind === "specimen" && has(lineKey(line));
  return (
    <button
      type="button"
      className={className}
      disabled={disabled || inBag}
      onClick={() => {
        add(line, document.querySelector("[data-fly-source]"));
        setJustAdded(true);
        setTimeout(() => setJustAdded(false), 1600);
      }}
    >
      {justAdded || inBag ? (
        <>
          <Check className="size-4" /> {inBag ? "In your bag" : "Added"}
        </>
      ) : (
        label
      )}
    </button>
  );
}

/**
 * Quick add on a shop card (livelier look, part D): a small square button beside the card's link, never inside it.
 * It adds the same line the item's own page would (a coral, or one of a one-size product) through the bag's `add`,
 * so the drawer opens as from the page; the server prices it, as always. `name` says what it adds, for screen readers.
 * The card's photo flies to the bag (part E).
 */
export function QuickAdd({ line, name, className = "" }: { line: BagLine; name: string; className?: string }) {
  const { add, has } = useBag();
  const [justAdded, setJustAdded] = useState(false);
  const inBag = line.kind === "specimen" && has(lineKey(line));
  const done = justAdded || inBag;
  return (
    <button
      type="button"
      className={`quick-add ${className}`}
      disabled={inBag}
      aria-label={inBag ? `${name} is in your bag` : `Add ${name} to bag`}
      data-quick-add=""
      onClick={(e) => {
        add(line, e.currentTarget.closest("[data-card]"));
        setJustAdded(true);
        setTimeout(() => setJustAdded(false), 1600);
      }}
    >
      {done ? <Check aria-hidden className="size-4" /> : <Plus aria-hidden className="size-[18px]" strokeWidth={2.2} />}
    </button>
  );
}
