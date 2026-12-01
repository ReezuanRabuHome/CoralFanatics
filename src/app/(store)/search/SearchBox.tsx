"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Search, X } from "lucide-react";

const suggestions = ["Acropora", "Hammer", "Tang", "Hermit crab", "Skimmer", "Ricordea"];
const DEBOUNCE_MS = 250;
const noop = () => () => {};

/**
 * The search box. The results are drawn on the server from the address, so typing updates the address
 * (replacing the entry, so the back button isn't filled with keystrokes) after 250 ms without typing,
 * and the page refreshes the results while the box keeps focus and the caret.
 */
export function SearchBox({ initial }: { initial: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [q, setQ] = useState(initial);
  // What this box has put in the address and the page hasn't answered yet, oldest first. An answer that is
  // one of these is the box's own doing; any other change of the address came from outside (a link in the
  // header, the back button) and replaces what is typed.
  const pushed = useRef<string[]>([]);
  const ready = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );

  useEffect(() => {
    input.current?.focus();
    return () => clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const own = pushed.current.indexOf(initial);
    if (own >= 0) {
      pushed.current = pushed.current.slice(own + 1);
      return;
    }
    pushed.current = [];
    clearTimeout(timer.current);
    setQ(initial);
  }, [initial]);

  const go = (value: string, delay: number) => {
    clearTimeout(timer.current);
    const next = value.trim() ? value : "";
    const url = next ? `/search?q=${encodeURIComponent(next)}` : "/search";
    timer.current = setTimeout(() => {
      pushed.current.push(next);
      router.replace(url, { scroll: false });
    }, delay);
  };
  const change = (value: string) => {
    setQ(value);
    go(value, DEBOUNCE_MS);
  };

  return (
    <div data-hydrates="" data-ready={ready ? "true" : undefined}>
      <label className="relative mx-auto block max-w-[720px]">
        <span className="sr-only">Search the shop</span>
        <Search className="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-fg-2" strokeWidth={1.75} />
        <input
          ref={input}
          value={q}
          onChange={(e) => change(e.target.value)}
          placeholder="Search corals, fish, equipment or a specimen ID"
          className="h-16 w-full rounded-[10px] border border-line bg-surface-2 pr-14 pl-14 text-[19px] outline-none placeholder:text-fg-3 focus:border-[var(--color-focus)] focus:shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-focus)_22%,transparent)]"
        />
        {q && (
          <button
            type="button"
            onClick={() => {
              setQ("");
              go("", 0);
              input.current?.focus();
            }}
            className="absolute top-1/2 right-4 grid size-8 -translate-y-1/2 place-items-center rounded-md bg-surface-3"
            aria-label="Clear search"
          >
            <X className="size-4" />
          </button>
        )}
      </label>

      {q.trim().length < 2 && (
        <div className="mx-auto mt-10 max-w-[720px]">
          <p className="text-[13px] text-fg-2">Popular searches</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {suggestions.map((sug) => (
              <button
                key={sug}
                type="button"
                onClick={() => {
                  setQ(sug);
                  go(sug, 0);
                  input.current?.focus();
                }}
                className="h-9 rounded-md bg-surface-3 px-4 text-[14px] hover:bg-line"
              >
                {sug}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
