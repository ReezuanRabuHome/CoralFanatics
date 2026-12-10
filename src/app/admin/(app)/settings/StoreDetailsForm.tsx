"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Plus, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { updateStoreDetailsAction } from "@/modules/settings/actions";
import {
  DEFAULT_STORE_DETAILS,
  dollarsText,
  MAX_DELIVERY_SLOTS,
  MAX_SOCIAL_LINKS,
  type PolicyBlanks,
  type StoreDetailsFormValues,
} from "@/modules/store-details/rules";

type TextField = "phone" | "email" | "whatsapp" | "legalName" | "deliveryDays" | keyof PolicyBlanks;

/** The code defaults, shown as each box's placeholder: what the shop shows while the box is empty. */
const D = DEFAULT_STORE_DETAILS;

const POLICY_LABELS: { key: keyof PolicyBlanks; label: string }[] = [
  { key: "collectionHold", label: "Collection hold (Q18)" },
  { key: "livestockReportWindow", label: "Livestock report window (Q19)" },
  { key: "livestockRemedy", label: "Livestock remedy (Q20)" },
  { key: "returnsDays", label: "Returns window (Q21)" },
  { key: "retentionOrders", label: "Order records kept (Q22)" },
  { key: "retentionEmails", label: "Emails kept (Q22)" },
  { key: "retentionStaffRecords", label: "Staff records kept (Q22)" },
  { key: "dpo", label: "Data Protection Officer (Q23)" },
];

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-[13px] text-fg-2">
          {hint}
        </p>
      )}
    </div>
  );
}

function Money({ id, value, placeholder, hint, onChange }: { id: string; value: string; placeholder: string; hint?: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-[15px] text-fg-2" aria-hidden>
        S$
      </span>
      <Input
        id={id}
        inputMode="decimal"
        className="pl-10"
        value={value}
        placeholder={placeholder}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/** Settings → Store details: what the shop, checkout, emails and policy pages show. An empty box keeps the code default. */
export function StoreDetailsForm({ initial }: { initial: StoreDetailsFormValues }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string }>();

  const set = <K extends keyof StoreDetailsFormValues>(key: K, value: StoreDetailsFormValues[K]) => setValues((v) => ({ ...v, [key]: value }));
  const text = (key: TextField) => ({
    id: `store-${key}`,
    value: values[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key, e.target.value),
  });

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage(undefined);
    start(async () => {
      try {
        const r = await updateStoreDetailsAction(values);
        if (!r.ok) return setMessage({ tone: "error", text: r.error });
        setMessage({ tone: "success", text: "Saved. The shop shows it within a few seconds." });
        router.refresh();
      } catch {
        setMessage({ tone: "error", text: ACTION_FAILED });
      }
    });
  }

  const social = values.social;
  const slots = values.deliverySlots;

  return (
    <form onSubmit={submit} data-hydrates="" data-ready={ready ? "true" : undefined} className="space-y-6" noValidate data-store-details="">
      <fieldset className="space-y-4">
        <h3 className="font-semibold">Shop</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="store-phone" label="Phone">
            <Input {...text("phone")} type="tel" autoComplete="off" placeholder={D.phone} />
          </Field>
          <Field id="store-email" label="Email">
            <Input {...text("email")} type="email" autoCapitalize="none" spellCheck={false} placeholder={D.email} />
          </Field>
          <Field id="store-whatsapp" label="WhatsApp number" hint="Include +65, e.g. +65 9123 4567. Leave it empty to hide WhatsApp on the shop.">
            <Input {...text("whatsapp")} type="tel" autoComplete="off" placeholder="Not shown" aria-describedby="store-whatsapp-hint" />
          </Field>
          <Field id="store-legalName" label="Legal name">
            <Input {...text("legalName")} placeholder={D.legalName} />
          </Field>
        </div>
        <div>
          <p className="mb-1.5 text-[14px] font-medium">Social links</p>
          {social.length === 0 && <p className="text-[13px] text-fg-2">None yet: the shop shows no social links.</p>}
          <ul className="space-y-2">
            {social.map((row, i) => (
              <li key={i} className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[180px_1fr_auto]">
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor={`store-social-${i}-label`} className="sr-only">
                    Link {i + 1} name
                  </Label>
                  <Input
                    id={`store-social-${i}-label`}
                    value={row.label}
                    placeholder="Instagram"
                    onChange={(e) =>
                      set(
                        "social",
                        social.map((s, j) => (j === i ? { ...s, label: e.target.value } : s)),
                      )
                    }
                  />
                </div>
                <div>
                  <Label htmlFor={`store-social-${i}-href`} className="sr-only">
                    Link {i + 1} address
                  </Label>
                  <Input
                    id={`store-social-${i}-href`}
                    type="url"
                    value={row.href}
                    placeholder="https://instagram.com/…"
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(e) =>
                      set(
                        "social",
                        social.map((s, j) => (j === i ? { ...s, href: e.target.value } : s)),
                      )
                    }
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 w-11 px-0"
                  aria-label={`Remove link ${i + 1}`}
                  onClick={() =>
                    set(
                      "social",
                      social.filter((_, j) => j !== i),
                    )
                  }
                >
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
          {social.length < MAX_SOCIAL_LINKS && (
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => set("social", [...social, { label: "", href: "" }])}>
              <Plus aria-hidden /> Add a link
            </Button>
          )}
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <h3 className="font-semibold">Delivery</h3>
        <Field id="store-deliveryDays" label="Delivery days" hint="For example: Tuesdays and Fridays.">
          <Input {...text("deliveryDays")} placeholder="To be confirmed" aria-describedby="store-deliveryDays-hint" />
        </Field>
        <div>
          <p className="mb-1.5 text-[14px] font-medium">Delivery times</p>
          {slots.length === 0 && <p className="text-[13px] text-fg-2">None saved: the checkout offers {D.deliverySlots.join(" and ")}.</p>}
          <ul className="space-y-2">
            {slots.map((slot, i) => (
              <li key={i} className="flex gap-2">
                <Label htmlFor={`store-slot-${i}`} className="sr-only">
                  Delivery time {i + 1}
                </Label>
                <Input
                  id={`store-slot-${i}`}
                  className="max-w-[220px]"
                  value={slot}
                  placeholder="12:00 – 16:00"
                  onChange={(e) =>
                    set(
                      "deliverySlots",
                      slots.map((s, j) => (j === i ? e.target.value : s)),
                    )
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 w-11 px-0"
                  aria-label={`Remove delivery time ${i + 1}`}
                  onClick={() =>
                    set(
                      "deliverySlots",
                      slots.filter((_, j) => j !== i),
                    )
                  }
                >
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
          {slots.length < MAX_DELIVERY_SLOTS && (
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => set("deliverySlots", [...slots, ""])}>
              <Plus aria-hidden /> Add a time
            </Button>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="store-deliveryFee" label="Delivery fee">
            <Money
              id="store-deliveryFee"
              value={values.deliveryFee}
              placeholder={dollarsText(D.deliveryFee.feeCents)}
              onChange={(v) => set("deliveryFee", v)}
            />
          </Field>
          <Field id="store-freeFrom" label="Free delivery from" hint="0 means never free.">
            <Money
              id="store-freeFrom"
              value={values.freeFrom}
              placeholder={dollarsText(D.deliveryFee.freeFromCents)}
              hint="0 means never free."
              onChange={(v) => set("freeFrom", v)}
            />
          </Field>
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <h3 className="font-semibold">Policy blanks</h3>
        <p className="text-[13px] text-fg-2">
          The policy pages keep their wording; these fill its blanks. An empty box shows today&apos;s draft value, marked to be confirmed.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {POLICY_LABELS.map(({ key, label }) => (
            <Field key={key} id={`store-${key}`} label={label}>
              <Input {...text(key)} placeholder={D.policy[key]} />
            </Field>
          ))}
        </div>
      </fieldset>

      <div aria-live="polite">{message && <Alert tone={message.tone}>{message.text}</Alert>}</div>
      <Button type="submit" className="h-11" disabled={pending}>
        Save store details
      </Button>
    </form>
  );
}
