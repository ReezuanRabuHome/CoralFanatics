"use client";

/**
 * The Member code field in the checkout's order summary (memberships design, "At checkout"). Apply asks the server
 * what the code takes off this bag (checkMemberCodeAction, a preview); Pay checks the code and prices the order again.
 * Enter in the field applies the code and never submits the payment form. The page is told only the words, the rate
 * and the amounts: never the member's name, email or phone.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { checkMemberCodeAction } from "@/modules/checkout/actions";
import type { CheckoutLine } from "@/modules/checkout/service";
import { coverageNote, RECHECK_LATER, recheckAnswer } from "@/modules/memberships/rules";

/** A code the server accepted for this bag: what the summary shows and Pay sends. `bag` is the bag it was checked for. */
export type AppliedCode = { code: string; text: string; ratePercent: number; discountCents: number; uncovered: string[]; bag: string };

const OFFLINE = "We couldn't check the code. Check your connection and try again.";

type Accepted = { text: string; ratePercent: number; discountCents: number; uncovered: string[] };
const appliedFrom = (code: string, r: Accepted, bag: string): AppliedCode => ({
  code: code.trim().toUpperCase(),
  text: r.text,
  ratePercent: r.ratePercent,
  discountCents: r.discountCents,
  uncovered: r.uncovered,
  bag,
});

export function MemberCode({
  lines,
  bag,
  applied,
  error,
  onApplied,
  onRemoved,
  onError,
}: {
  /** The bag as Pay sends it, and a key that changes whenever its lines, quantities or prices do. */
  lines: CheckoutLine[];
  bag: string;
  applied: AppliedCode | null;
  /** Why the code gives no discount (from Apply, a re-check, or Pay), shown under the field. */
  error: string | null;
  onApplied: (a: AppliedCode) => void;
  onRemoved: () => void;
  onError: (message: string | null) => void;
}) {
  const [value, setValue] = useState(applied?.code ?? "");
  const [busy, setBusy] = useState(false);
  // The code stayed applied but couldn't be checked again for the changed bag (too many checks just now).
  const [stale, setStale] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();

  async function check(code: string) {
    setBusy(true);
    const r = await checkMemberCodeAction({ code, lines }).catch(() => null);
    setBusy(false);
    if (!r) return onError(OFFLINE);
    setStale(false);
    if (!r.ok) {
      onRemoved();
      return onError(r.error);
    }
    onError(null);
    onApplied(appliedFrom(code, r, bag));
  }

  function apply() {
    if (busy) return;
    const code = value.trim();
    if (!code) {
      onError("Enter your member code.");
      input.current?.focus();
      return;
    }
    void check(code);
  }

  // The bag changed while a code is applied (a line, a quantity or a price): check it again for the new bag. A refusal
  // of the code clears it; too many checks, or a lost answer, keep it (Pay checks the code again on the server anyway),
  // and too many checks says so. An answer for an older bag is dropped.
  useEffect(() => {
    if (!applied || applied.bag === bag) return;
    let current = true;
    checkMemberCodeAction({ code: applied.code, lines }).then(
      (r) => {
        if (!current) return;
        const next = recheckAnswer(r);
        if (r.ok) {
          setStale(false);
          return onApplied(appliedFrom(applied.code, r, bag));
        }
        if (next === "keep") return setStale(true);
        setStale(false);
        onRemoved();
        onError(r.error);
      },
      () => {},
    );
    return () => {
      current = false;
    };
    // Only a new bag starts a re-check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bag]);

  return (
    <div className="mt-4 border-b border-line pb-5">
      <label htmlFor="member-code" className="label">
        Member code
      </label>
      <div className="flex gap-2">
        <input
          ref={input}
          id="member-code"
          className="field min-w-0 flex-1 uppercase"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={20}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) onError(null);
          }}
          onKeyDown={(e) => {
            // Enter applies the code; it must never submit the payment form.
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
            }
          }}
        />
        <button type="button" className="btn btn-outline shrink-0 px-5" onClick={apply} disabled={busy} aria-busy={busy || undefined}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-label="Checking the code" /> : "Apply"}
        </button>
      </div>
      {applied && (
        <div className="mt-3 flex items-start justify-between gap-3">
          <p role="status" className="t-small">
            {applied.text}
          </p>
          <button
            type="button"
            className="link t-small shrink-0 underline"
            onClick={() => {
              setStale(false);
              onRemoved();
              input.current?.focus();
            }}
          >
            Remove<span className="sr-only"> member code</span>
          </button>
        </div>
      )}
      {applied && coverageNote(applied.discountCents, applied.uncovered) && (
        <p className="t-small mt-2 text-fg-2" data-testid="member-coverage-note">
          {coverageNote(applied.discountCents, applied.uncovered)}
        </p>
      )}
      {applied && stale && (
        <p role="status" className="t-small mt-2 text-fg-2" data-testid="member-recheck-later">
          {RECHECK_LATER}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="t-small mt-2 text-[#f5a090]">
          {error}
        </p>
      )}
    </div>
  );
}
