"use client";

/**
 * The checkout form. It sends only what is being bought (coral codes, size ids and quantities) and the shopper's
 * details; the server prices everything, holds the items and starts the HitPay payment (placeOrderAction). The
 * hold panel then counts down the real hold, and "Pay now" opens HitPay's page.
 *
 * One idempotency key per attempt: a repeated press, or a retry after a lost answer, finds the same order. Any
 * refusal, and any change to the bag or the details, starts a new attempt with a new key, so nobody is ever sent
 * to pay for an older bag. The bag itself is only emptied once the order is paid (on the confirmation page).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, Lock, Store, Truck } from "lucide-react";
import { HoldPanel, type HoldItem } from "@/components/store/HoldPanel";
import { useBag, type ResolvedLine } from "@/components/store/bag";
import { StorePhoto } from "@/components/store/StorePhoto";
import { formatPrice, formatPriceShort } from "@/lib/money";
import { policies } from "@/config/placeholders";
import { cancelOrderAction, placeOrderAction, retryPaymentAction } from "@/modules/checkout/actions";
import { isPostalCode, normalisePhone, PHONE_MESSAGE, POSTAL_MESSAGE } from "@/modules/checkout/contact";
import { deliveryFeeFor, freeDeliveryShortfall, type DeliveryFee } from "@/modules/checkout/fees";
import { TERMS_CHANGED } from "@/modules/policies/messages";
import { deliveryFeeText } from "@/modules/store-details/rules";
import type { HeldOrderView } from "@/modules/checkout/order-access";
import { MemberCode, type AppliedCode } from "./MemberCode";

type Method = "COLLECTION" | "DELIVERY";
/** A day the shopper can choose, with its windows, as the server worked them out. */
export type DayChoice = { value: string; label: string; windows: string[] };

type Hold = {
  number: string;
  mode: "pay" | "failed";
  checkoutUrl: string | null;
  holdEndsAt: string;
  now: string;
  totalCents: number;
  memberDiscount: HeldOrderView["memberDiscount"];
  items: HoldItem[];
};

const OFFLINE = "We couldn't reach the shop. Check your connection and try again.";

/** The bag as placeOrderAction and the member code check read it: coral codes, size ids and quantities. */
const toCheckoutLines = (lines: ResolvedLine[]) =>
  lines.map((l) =>
    l.kind === "specimen" ? { kind: "specimen" as const, code: l.key.slice(2) } : { kind: "variant" as const, variantId: l.key.slice(2), qty: l.qty },
  );
const noop = () => () => {};

const holdItem = (l: ResolvedLine): HoldItem => ({
  title: l.title,
  subtitle: l.subtitle,
  code: l.kind === "specimen" ? l.key.slice(2) : undefined,
  photo: l.photo,
  qty: l.qty,
  unitCents: l.unitCents,
});

const fromHeld = (h: HeldOrderView): Hold => ({
  number: h.number,
  mode: h.mode,
  checkoutUrl: h.checkoutUrl,
  holdEndsAt: h.holdEndsAt,
  now: h.now,
  totalCents: h.totalCents,
  memberDiscount: h.memberDiscount,
  items: h.items.map((i) => ({ title: i.title, subtitle: i.detail, code: i.code ?? undefined, photo: i.photo, qty: i.qty, unitCents: i.unitCents })),
});

function Step({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line py-10 first:border-t-0 first:pt-0">
      <h2 className="t-h3 mb-6 md:text-[28px] md:tracking-[-0.025em]">{title}</h2>
      {children}
    </section>
  );
}

/** The phone and postal code follow the server's rules, with its words, as the shopper types. */
function checkContact(form: HTMLFormElement) {
  const phone = form.elements.namedItem("phone");
  if (phone instanceof HTMLInputElement) phone.setCustomValidity(phone.value.trim() === "" || normalisePhone(phone.value) ? "" : PHONE_MESSAGE);
  const postal = form.elements.namedItem("postal");
  if (postal instanceof HTMLInputElement) postal.setCustomValidity(postal.value.trim() === "" || isPostalCode(postal.value.trim()) ? "" : POSTAL_MESSAGE);
}

/** An open outlet the shopper can collect from, as the page shows it. */
export type CollectOutlet = { id: string; name: string; address: string; hours: string };

export function CheckoutForm({
  days,
  outlets,
  holdSeconds,
  held,
  deliveryFee,
  livestockTerms,
  livestockTermsVersion,
}: {
  /** Delivery's days, and each outlet's collection days by outlet id (from its opening hours). */
  days: { COLLECTION: Record<string, DayChoice[]>; DELIVERY: DayChoice[] };
  outlets: CollectOutlet[];
  holdSeconds: number;
  held: HeldOrderView | null;
  /** The Store details' fee, for display: Pay prices the order on the server, and the hold panel shows its total. */
  deliveryFee: DeliveryFee;
  /** The livestock terms summary shown above the checkbox, and its version, sent with Pay. */
  livestockTerms: string;
  livestockTermsVersion: string;
}) {
  const { lines, subtotalCents, containsLivestock, preOrderWait, ready, status, refresh, remove, setQty } = useBag();
  const router = useRouter();
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<Method>("COLLECTION");
  const [outletId, setOutletId] = useState(outlets[0]?.id ?? "");
  const daysFor = (m: Method, o = outletId) => (m === "COLLECTION" ? (days.COLLECTION[o] ?? []) : days.DELIVERY);
  const [date, setDate] = useState(daysFor("COLLECTION")[0]?.value ?? "");
  const [slot, setSlot] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [hold, setHold] = useState<Hold | null>(() => (held ? fromHeld(held) : null));
  // Escape closes the hold panel without cancelling: the hold stays, and pressing Pay shows it again.
  const [holdHidden, setHoldHidden] = useState(false);
  const [holdBusy, setHoldBusy] = useState(false);
  const [holdError, setHoldError] = useState<string | null>(null);
  const payButton = useRef<HTMLButtonElement>(null);
  // The member code: applied only once the server has accepted it for this bag; Pay sends it and checks it again.
  const [member, setMember] = useState<AppliedCode | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);

  // One key per attempt. Cleared after every answer and on any change, so the next press is a new attempt.
  const attemptKey = useRef<string | null>(null);
  const bagShape = lines.map((l) => `${l.key}:${l.qty}`).join("|");
  useEffect(() => {
    attemptKey.current = null;
  }, [bagShape]);
  // Applying, changing or removing the code is a new attempt too.
  const appliedCode = member?.code ?? "";
  useEffect(() => {
    attemptKey.current = null;
  }, [appliedCode]);
  // What the member code was checked for: the lines, quantities and prices (a price change re-checks it).
  const memberBag = lines.map((l) => `${l.key}:${l.qty}:${l.unitCents}`).join("|");

  // Prices and stock are checked with the server whenever checkout opens.
  useEffect(() => refresh(), [refresh]);

  const choices = daysFor(method);
  const collectAt = outlets.find((o) => o.id === outletId);
  const day = choices.find((d) => d.value === date) ?? choices[0];
  const windows = day?.windows ?? [];
  const window_ = windows.includes(slot) ? slot : (windows[0] ?? "");
  const deliveryCents = deliveryFeeFor(method, subtotalCents, deliveryFee);
  // Null when there is nothing to save up for (never free, or no fee): the free-delivery lines are left out.
  const shortfall = freeDeliveryShortfall(subtotalCents, deliveryFee);
  const freeFrom = formatPriceShort(deliveryFee.freeFromCents);
  const feeText = deliveryFeeText(deliveryFee);
  const discountCents = member?.discountCents ?? 0;
  // Free delivery is judged on the items before the member discount, as on the server (computeTotals).
  const total = subtotalCents - discountCents + deliveryCents;

  // When the hold panel closes (Cancel, Start again or Escape), keyboard focus goes back to where the shopper was: the
  // Pay button. Done in an effect once the panel has gone, not straight away: until the panel's own clean-up has run,
  // the form behind it is still inert and can't take focus (a requestAnimationFrame could run before that and lose it).
  // React runs a removed component's effect clean-ups before the effects of the components that stay.
  const panelShown = !!hold && !holdHidden;
  const focusPayOnClose = useRef(false);
  useEffect(() => {
    if (panelShown || !focusPayOnClose.current) return;
    focusPayOnClose.current = false;
    payButton.current?.focus();
  }, [panelShown]);

  const closeHold = useCallback(() => {
    setHold(null);
    setHoldHidden(false);
    setHoldError(null);
    setPaying(false);
    focusPayOnClose.current = true;
  }, []);

  /** Escape: the panel closes, the order stays held. */
  const hideHold = useCallback(() => {
    setHoldHidden(true);
    focusPayOnClose.current = true;
  }, []);

  /** Cancel (or Start again): the order is released at once, so its items are back on sale. */
  const cancelHold = useCallback(async () => {
    if (!hold) return;
    setHoldBusy(true);
    const r = await cancelOrderAction(hold.number).catch(() => null);
    setHoldBusy(false);
    if (!r) return setHoldError(OFFLINE);
    if (!r.ok && r.code === "ALREADY_PAID") return router.push(`/checkout/confirmation?order=${encodeURIComponent(hold.number)}`);
    // Refused (too many tries, or this device lost the order's cookie): the hold is still there, so say why and stay.
    if (!r.ok) return setHoldError(r.error);
    closeHold();
  }, [hold, closeHold, router]);

  const retry = useCallback(async () => {
    if (!hold) return;
    setHoldBusy(true);
    setHoldError(null);
    const r = await retryPaymentAction(hold.number).catch(() => null);
    if (r?.ok) return window.location.assign(r.checkoutUrl);
    setHoldBusy(false);
    setHoldError(r ? r.error : OFFLINE);
  }, [hold]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (hold) return setHoldHidden(false); // an order is held already: show its panel again (closed with Escape)
    if (paying) return; // a second press while an order is on its way does nothing
    const form = e.currentTarget;
    checkContact(form);
    if (!form.checkValidity()) {
      // Take the shopper straight to the first missing or wrong detail.
      const first = form.querySelector<HTMLInputElement>(":invalid");
      setError(first?.validity.customError ? first.validationMessage : "Please complete the highlighted details.");
      first?.scrollIntoView({ behavior: "smooth", block: "center" });
      first?.focus({ preventScroll: true });
      form.reportValidity();
      return;
    }
    setError(null);
    setPaying(true);
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const placed = lines.map(holdItem);
    attemptKey.current ??= crypto.randomUUID();
    const input = {
      lines: toCheckoutLines(lines),
      email: text("email"),
      name: text("name"),
      phone: text("phone"),
      method,
      ...(method === "COLLECTION" ? { collectionOutletId: outletId } : {}),
      // A pre-order has no day yet: the shop arranges it when the item arrives (pre-order design).
      ...(preOrderWait ? {} : { date: text("date"), window: text("slot") }),
      ...(method === "DELIVERY"
        ? { address: { postalCode: text("postal"), street: text("street"), unit: text("unit") || undefined, building: text("building") || undefined } }
        : {}),
      livestockTermsAccepted: containsLivestock && agreed,
      ...(containsLivestock ? { livestockTermsVersion } : {}),
      idempotencyKey: attemptKey.current,
      ...(member ? { memberCode: member.code } : {}),
    };
    let r: Awaited<ReturnType<typeof placeOrderAction>>;
    try {
      r = await placeOrderAction(input);
    } catch {
      // The answer was lost: the same key is kept, so pressing Pay again finds the order if it was placed.
      setPaying(false);
      setError(OFFLINE);
      return;
    }
    // An answer settles the attempt, except "too many tries" and "still starting": pressing again repeats it.
    if (r.ok || (r.code !== "TOO_MANY" && r.code !== "STILL_STARTING")) attemptKey.current = null;
    if (!r.ok && r.code === "MEMBER_CODE") {
      // The code stopped working since Apply (ended, changed): it is cleared and the words go under its field.
      setPaying(false);
      setMember(null);
      setMemberError(r.error);
      document.getElementById("member-code")?.focus();
      return;
    }
    if (!r.ok) {
      setPaying(false);
      setError(r.error);
      if (r.error === TERMS_CHANGED) {
        // The terms were saved again since this page loaded: the box is unticked and the page fetches the new text.
        setAgreed(false);
        router.refresh();
      }
      if (r.gone) {
        // The bag drops what has gone and keeps what is left of the rest.
        for (const code of r.gone.codes) remove(`s:${code}`);
        for (const v of r.gone.variants) {
          if (v.available > 0) setQty(`v:${v.variantId}`, v.available);
          else remove(`v:${v.variantId}`);
        }
        refresh();
      }
      return;
    }
    setHold({
      number: r.number,
      mode: "pay",
      checkoutUrl: r.checkoutUrl,
      holdEndsAt: r.holdEndsAt,
      now: r.now,
      totalCents: r.totalCents,
      memberDiscount: r.memberDiscount,
      items: placed,
    });
    // The modal panel covers the button; if it is closed with Escape, Pay shows it again.
    setPaying(false);
  }

  const panel = hold && !holdHidden && (
    <HoldPanel
      key={`${hold.number}-${hold.holdEndsAt}`}
      number={hold.number}
      items={hold.items}
      totalCents={hold.totalCents}
      memberDiscount={hold.memberDiscount}
      endsAt={hold.holdEndsAt}
      serverNow={hold.now}
      holdSeconds={holdSeconds}
      mode={hold.mode}
      checkoutUrl={hold.checkoutUrl}
      busy={holdBusy}
      error={holdError}
      onRetry={retry}
      onCancel={cancelHold}
      onClose={hideHold}
    />
  );

  if (!ready) return <div data-surface="reading" className="surface-reading min-h-dvh bg-surface" />;

  if (lines.length === 0) {
    const offline = status === "error";
    return (
      <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
        <div className="container-content flex min-h-[75vh] flex-col items-center justify-center pt-12 text-center">
          {error && (
            <p role="alert" className="t-small mb-6 max-w-[42ch] text-[#f5a090]">
              {error}
            </p>
          )}
          <h1 className="t-section">{offline ? <>Couldn&rsquo;t update prices</> : "Your bag is empty"}</h1>
          <p className="t-sub mt-4 text-fg-2">
            {offline ? "Your bag is safe. Check your connection and try again." : "Add a coral or two, then come back to check out."}
          </p>
          {offline ? (
            <button type="button" className="btn btn-primary mt-8" onClick={refresh}>
              Try again
            </button>
          ) : (
            <Link href="/new-arrivals" className="btn btn-primary mt-8">
              See new arrivals
            </Link>
          )}
        </div>
        {panel}
      </div>
    );
  }

  return (
    <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
      <div className="container-wide pt-24 pb-24 lg:pt-28">
        <h1 className="t-section">Checkout</h1>
        <p className="t-sub mt-3 text-fg-2">No account needed.</p>

        <form
          className="mt-12 grid gap-12 lg:grid-cols-12 lg:gap-16"
          noValidate
          data-hydrates=""
          data-ready={hydrated ? "true" : undefined}
          onChange={() => {
            // Any change to the details is a new attempt.
            attemptKey.current = null;
          }}
          onInput={(e) => checkContact(e.currentTarget)}
          onSubmit={submit}
        >
          <div className="min-w-0 lg:col-span-7">
            <Step title="How would you like to get your order?">
              <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Collection or delivery">
                {(
                  [
                    {
                      id: "COLLECTION",
                      icon: Store,
                      title: "Collect in store",
                      desc: outlets.length > 1 ? "Choose the outlet below" : `At ${outlets[0]?.name ?? "our outlet"}`,
                      price: "Free",
                    },
                    {
                      id: "DELIVERY",
                      icon: Truck,
                      title: "Deliver to me",
                      desc: "Singapore addresses only",
                      price: feeText.charAt(0).toUpperCase() + feeText.slice(1),
                    },
                  ] as const
                ).map((o) => {
                  const on = method === o.id;
                  return (
                    <label
                      key={o.id}
                      className={`flex cursor-pointer flex-col rounded-[10px] border bg-surface-2 p-5 transition-colors ${on ? "border-accent ring-1 ring-accent" : "border-field hover:border-fg-2"}`}
                    >
                      <input
                        type="radio"
                        name="method"
                        className="sr-only"
                        checked={on}
                        onChange={() => {
                          setMethod(o.id);
                          setDate(daysFor(o.id)[0]?.value ?? "");
                        }}
                      />
                      <o.icon className="size-6" strokeWidth={1.4} aria-hidden />
                      <span className="mt-4 text-[17px] font-semibold">{o.title}</span>
                      <span className="t-small mt-1 text-fg-2">{o.desc}</span>
                      <span className="t-small mt-3">{o.price}</span>
                    </label>
                  );
                })}
              </div>
            </Step>

            <Step title={method === "COLLECTION" ? "Where and when would you like to collect?" : "Where should we deliver?"}>
              {method === "COLLECTION" && (
                <fieldset className="mb-5">
                  <legend className="label">Collect from</legend>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {outlets.map((o) => {
                      const on = o.id === outletId;
                      return (
                        <label
                          key={o.id}
                          className={`flex cursor-pointer flex-col rounded-[10px] border bg-surface-2 p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus ${on ? "border-accent ring-1 ring-accent" : "border-field hover:border-fg-2"}`}
                        >
                          <input
                            type="radio"
                            name="collectionOutletId"
                            value={o.id}
                            className="sr-only"
                            checked={on}
                            onChange={() => {
                              setOutletId(o.id);
                              setDate(daysFor("COLLECTION", o.id)[0]?.value ?? "");
                            }}
                          />
                          <span className="text-[17px] font-semibold">{o.name}</span>
                          <span className="t-small mt-1 text-fg-2">{o.address}</span>
                          <span className="t-small mt-1 text-fg-2">{o.hours}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}
              {method === "DELIVERY" && (
                <div className="mb-5 grid gap-4 sm:grid-cols-3">
                  <div>
                    <label htmlFor="postal" className="label">
                      Postal code
                    </label>
                    <input id="postal" name="postal" required inputMode="numeric" autoComplete="postal-code" maxLength={6} className="field tabular" />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="street" className="label">
                      Block and street
                    </label>
                    <input id="street" name="street" required autoComplete="address-line1" maxLength={200} className="field" />
                  </div>
                  <div>
                    <label htmlFor="unit" className="label">
                      Unit
                    </label>
                    <input id="unit" name="unit" autoComplete="address-line2" maxLength={20} className="field" placeholder="#12-345" />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="building" className="label">
                      Building name (optional)
                    </label>
                    <input id="building" name="building" maxLength={100} className="field" />
                  </div>
                </div>
              )}
              {preOrderWait ? (
                <p className="text-[17px] text-fg-2" data-testid="pre-order-day">
                  Your order includes a pre-order item ({preOrderWait}). We&rsquo;ll contact you to arrange{" "}
                  {method === "COLLECTION" ? "collection" : "delivery"} when it arrives, and everything in your order comes together.
                </p>
              ) : (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="date" className="label">
                        Date
                      </label>
                      <select id="date" name="date" required className="field" value={day?.value ?? ""} onChange={(e) => setDate(e.target.value)}>
                        {choices.map((d) => (
                          <option key={d.value} value={d.value}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="slot" className="label">
                        Time
                      </label>
                      <select id="slot" name="slot" required className="field" value={window_} onChange={(e) => setSlot(e.target.value)}>
                        {windows.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <p className="t-small mt-3 text-fg-2">
                    {method === "COLLECTION"
                      ? `Times follow ${collectAt?.name ?? "the outlet"}'s opening hours. Same-day collection closes 2 hours before a time ends.`
                      : "Delivery days and times are still to be confirmed by the shop."}
                  </p>
                </>
              )}
            </Step>

            <Step title="How can we reach you?">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="email" className="label">
                    Email
                  </label>
                  <input id="email" name="email" type="email" required autoComplete="email" maxLength={254} className="field" />
                  <p className="t-small mt-2 text-fg-2">We&rsquo;ll send your confirmation and updates here.</p>
                </div>
                <div>
                  <label htmlFor="name" className="label">
                    Full name
                  </label>
                  <input id="name" name="name" required autoComplete="name" maxLength={100} className="field" />
                </div>
                <div>
                  <label htmlFor="phone" className="label">
                    Mobile number
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-[17px] text-fg-2">+65</span>
                    <input
                      id="phone"
                      name="phone"
                      required
                      inputMode="tel"
                      autoComplete="tel-national"
                      placeholder="8123 4567"
                      maxLength={30}
                      className="field pl-14"
                    />
                  </div>
                </div>
              </div>
            </Step>

            {containsLivestock && (
              <Step title="Livestock terms">
                <p className="text-[17px] text-fg-2">{livestockTerms}</p>
                <p className="mt-3 text-[17px]">
                  <Link href="/policies/livestock" target="_blank" className="link">
                    Read the livestock guarantee<span className="sr-only"> (opens in a new tab)</span>
                  </Link>
                </p>
                <label className="mt-6 flex cursor-pointer items-start gap-3 text-[17px]">
                  <input
                    type="checkbox"
                    required
                    className="mt-1 size-5 shrink-0 accent-[var(--color-accent)]"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                  />
                  {preOrderWait
                    ? "I accept the livestock terms and will be ready to receive live animals on the day we arrange."
                    : "I accept the livestock terms and will be ready to receive live animals on the date I chose."}
                </label>
              </Step>
            )}
          </div>

          <aside className="min-w-0 lg:col-span-5">
            <div className="rounded-[10px] border border-line bg-surface-2 p-6 md:p-8 lg:sticky lg:top-20">
              <h2 className="t-h3">Your bag</h2>
              <ul className="mt-4">
                {lines.map((l) => (
                  <li key={l.key} className="flex items-center gap-4 border-b border-line py-4">
                    <div className="w-16 shrink-0 overflow-hidden rounded-xl">
                      <StorePhoto photo={l.photo} alt={l.photoLabel} tone={l.kind === "specimen" ? "specimen" : "white"} compact sizes="64px" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold">{l.title}</p>
                      <p className="t-small text-fg-2">
                        {l.subtitle}
                        {l.qty > 1 ? ` × ${l.qty}` : ""}
                      </p>
                    </div>
                    <span className="tabular text-[15px]">{formatPrice(l.unitCents * l.qty)}</span>
                  </li>
                ))}
              </ul>
              <MemberCode
                lines={toCheckoutLines(lines)}
                bag={memberBag}
                applied={member}
                error={memberError}
                onApplied={setMember}
                onRemoved={() => setMember(null)}
                onError={setMemberError}
              />
              <dl className="mt-4 space-y-2 text-[15px]">
                <div className="flex justify-between">
                  <dt className="text-fg-2">Subtotal</dt>
                  <dd className="tabular">{formatPrice(subtotalCents)}</dd>
                </div>
                {member && member.discountCents > 0 && (
                  <div className="flex justify-between" data-testid="member-discount">
                    <dt className="text-fg-2">Member discount ({member.ratePercent}%)</dt>
                    <dd className="tabular">−{formatPrice(member.discountCents)}</dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-fg-2">{method === "COLLECTION" ? "Collection" : "Delivery"}</dt>
                  <dd className="tabular">{deliveryCents ? formatPrice(deliveryCents) : "Free"}</dd>
                </div>
                {method === "DELIVERY" && shortfall !== null && (
                  <div className="t-small text-fg-2" data-testid="free-delivery">
                    <p>Free delivery from {freeFrom}</p>
                    {shortfall > 0 && <p>Add {formatPrice(shortfall)} more for free delivery</p>}
                  </div>
                )}
                <div className="flex justify-between border-t border-line pt-4 text-[21px] font-semibold tracking-[-0.02em]">
                  <dt>Total</dt>
                  <dd className="tabular">{formatPrice(total)}</dd>
                </div>
              </dl>
              <p className="t-small mt-2 text-fg-2">{policies.priceNote}</p>
              <button ref={payButton} type="submit" className="btn btn-primary btn-lg mt-8 w-full" disabled={paying} aria-live="polite">
                {paying ? (
                  <>
                    <Loader2 className="size-4 animate-spin" /> Holding your items…
                  </>
                ) : (
                  <>Pay {formatPrice(total)}</>
                )}
              </button>
              {preOrderWait && <p className="t-small mt-3 text-center text-fg-2">Pre-orders are ordered in for you and can&rsquo;t be cancelled once paid.</p>}
              {error && (
                <p role="alert" className="t-small mt-3 text-center text-[#f5a090]">
                  {error}
                </p>
              )}
              <p className="t-small mt-4 flex items-start justify-center gap-1.5 text-center text-fg-2">
                <Lock className="mt-0.5 size-3.5 shrink-0" /> Pay securely with PayNow or card on HitPay. We never see your card details.
              </p>
            </div>
          </aside>
        </form>
      </div>
      {panel}
    </div>
  );
}
