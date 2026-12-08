"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { addMemberAction, updateMemberAction } from "@/modules/memberships/actions";
import { MAX_RATE, MIN_RATE, suggestCode, yearLessADay, type Coverage } from "@/modules/memberships/rules";

export type Section = { id: string; name: string };

const textareaClass =
  "min-h-[88px] w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none";

/** Name, email, phone, rate and note: the fields Add and Edit share. */
function DetailFields({
  idPrefix,
  initial,
  onName,
  afterContact,
}: {
  idPrefix: string;
  initial: { name: string; email: string; phone: string; ratePercent: string; note: string };
  onName?: (name: string) => void;
  /** Add member's code field, between the contact details and the rate. */
  afterContact?: React.ReactNode;
}) {
  return (
    <>
      <div>
        <Label htmlFor={`${idPrefix}-name`}>Full name</Label>
        <Input
          id={`${idPrefix}-name`}
          name="name"
          required
          maxLength={200}
          autoComplete="off"
          defaultValue={initial.name}
          onChange={(e) => onName?.(e.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idPrefix}-email`}>Email</Label>
          <Input id={`${idPrefix}-email`} name="email" type="email" maxLength={254} autoComplete="off" spellCheck={false} defaultValue={initial.email} />
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-phone`}>Phone</Label>
          <Input
            id={`${idPrefix}-phone`}
            name="phone"
            type="tel"
            maxLength={30}
            autoComplete="off"
            aria-describedby={`${idPrefix}-contact-hint`}
            defaultValue={initial.phone}
          />
        </div>
        <p id={`${idPrefix}-contact-hint`} className="-mt-2 text-[13px] text-fg-2 sm:col-span-2">
          An email or a phone number, or both.
        </p>
      </div>
      {afterContact}
      <div className="max-w-[12rem]">
        <Label htmlFor={`${idPrefix}-rate`}>Rate (%)</Label>
        <Input
          id={`${idPrefix}-rate`}
          name="ratePercent"
          type="number"
          inputMode="numeric"
          min={MIN_RATE}
          max={MAX_RATE}
          step={1}
          required
          aria-describedby={`${idPrefix}-rate-hint`}
          defaultValue={initial.ratePercent}
          className="tabular"
        />
        <p id={`${idPrefix}-rate-hint`} className="mt-1 text-[13px] text-fg-2">
          A whole number from {MIN_RATE} to {MAX_RATE}.
        </p>
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-note`}>Staff note</Label>
        <textarea
          id={`${idPrefix}-note`}
          name="note"
          maxLength={2000}
          aria-describedby={`${idPrefix}-note-hint`}
          defaultValue={initial.note}
          className={textareaClass}
        />
        <p id={`${idPrefix}-note-hint`} className="mt-1 text-[13px] text-fg-2">
          Internal. Never shown to the member.
        </p>
      </div>
    </>
  );
}

/** Everything, or ticks for each top-level section. The Owner's only: the page leaves it out for everyone else. */
export function CoversFields({ idPrefix, sections, initial }: { idPrefix: string; sections: Section[]; initial: Coverage }) {
  const [all, setAll] = useState(initial.all);
  const chosen = new Set(initial.all ? [] : initial.sectionIds);
  return (
    <fieldset aria-describedby={`${idPrefix}-covers-hint`}>
      <legend className="mb-1.5 text-[14px] font-medium">Covers</legend>
      <p id={`${idPrefix}-covers-hint`} className="mb-2 text-[13px] text-fg-2">
        The items the discount applies to. Delivery is never discounted.
      </p>
      <div className="space-y-1">
        <label className="flex min-h-11 items-center gap-2">
          <input type="radio" name="coversAll" value="yes" checked={all} onChange={() => setAll(true)} className="size-5 accent-[var(--color-accent)]" />
          Everything
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="radio" name="coversAll" value="no" checked={!all} onChange={() => setAll(false)} className="size-5 accent-[var(--color-accent)]" />
          Chosen sections
        </label>
      </div>
      {!all && (
        <ul className="mt-1 ml-7 space-y-1">
          {sections.map((s) => (
            <li key={s.id}>
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" name="section" value={s.id} defaultChecked={chosen.has(s.id)} className="size-5 accent-[var(--color-accent)]" />
                {s.name}
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

/** The coverage the form's fields hold (section ids in the list's order). */
export function coverageFrom(f: FormData): Coverage {
  return f.get("coversAll") === "no" ? { all: false, sectionIds: f.getAll("section").map(String) } : { all: true };
}

const text = (f: FormData, k: string) => String(f.get(k) ?? "");
const rateOf = (f: FormData) => {
  const v = text(f, "ratePercent").trim();
  return v === "" ? null : Number(v);
};

/** Add member: the details, the code (suggested from the name while the field is empty), the dates and, for the Owner, Covers. */
export function AddMemberForm({ today, sections }: { today: string; sections?: Section[] }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const errorRef = useRef<HTMLDivElement>(null);
  const [code, setCode] = useState("");
  const suggested = useRef("");
  const digits = useRef("");
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState(yearLessADay(today));

  function onName(name: string) {
    if (code !== "" && code !== suggested.current) return;
    if (!digits.current) digits.current = String(10 + Math.floor(Math.random() * 90));
    const next = name.trim() ? suggestCode(name, () => digits.current) : "";
    suggested.current = next;
    setCode(next);
  }

  function onStart(day: string) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(startsOn) && endsOn === yearLessADay(startsOn) && /^\d{4}-\d{2}-\d{2}$/.test(day)) setEndsOn(yearLessADay(day));
    setStartsOn(day);
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(undefined);
    start(async () => {
      try {
        const r = await addMemberAction({
          name: text(f, "name"),
          email: text(f, "email"),
          phone: text(f, "phone"),
          note: text(f, "note"),
          ratePercent: rateOf(f),
          code,
          startsOn,
          endsOn,
          ...(sections ? { coverage: coverageFrom(f) } : {}),
        });
        if (!r.ok) {
          setError(r.error);
          requestAnimationFrame(() => errorRef.current?.focus());
          return;
        }
        router.push(`/admin/customers/members/${r.id}`);
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate aria-label="Add member" data-hydrates="" data-ready={ready ? "true" : undefined} className="mt-6 max-w-2xl space-y-5">
      <div ref={errorRef} tabIndex={-1} className="focus:outline-none">
        {error && <Alert>{error}</Alert>}
      </div>
      <DetailFields
        idPrefix="member"
        initial={{ name: "", email: "", phone: "", ratePercent: "", note: "" }}
        onName={onName}
        afterContact={
          <div className="max-w-sm">
            <Label htmlFor="member-code">Code</Label>
            <Input
              id="member-code"
              name="code"
              required
              maxLength={20}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-describedby="member-code-hint"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="font-mono uppercase"
            />
            <p id="member-code-hint" className="mt-1 text-[13px] text-fg-2">
              4 to 20 letters and numbers, no spaces. The member types it at checkout. A code is never given out twice.
            </p>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="member-starts">Starts</Label>
          <Input id="member-starts" name="startsOn" type="date" required value={startsOn} onChange={(e) => onStart(e.target.value)} className="tabular" />
        </div>
        <div>
          <Label htmlFor="member-ends">Ends</Label>
          <Input
            id="member-ends"
            name="endsOn"
            type="date"
            required
            value={endsOn}
            onChange={(e) => setEndsOn(e.target.value)}
            aria-describedby="member-ends-hint"
            className="tabular"
          />
          <p id="member-ends-hint" className="mt-1 text-[13px] text-fg-2">
            The last day the code works. A year less a day unless you change it.
          </p>
        </div>
      </div>
      {sections && <CoversFields idPrefix="member" sections={sections} initial={{ all: true }} />}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button type="submit" className="h-11" disabled={pending}>
          Add member
        </Button>
        <Link
          href="/admin/customers/members"
          className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}

/** Edit details: the person's details and the rate (dates change only through Renew and End now). */
export function EditMemberForm({
  member: m,
  onDone,
  onCancel,
}: {
  member: { id: string; name: string; email: string | null; phone: string | null; note: string | null; ratePercent: number };
  onDone: () => void;
  onCancel: () => void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(undefined);
    start(async () => {
      try {
        const r = await updateMemberAction({
          id: m.id,
          name: text(f, "name"),
          email: text(f, "email"),
          phone: text(f, "phone"),
          note: text(f, "note"),
          ratePercent: rateOf(f),
        });
        if (!r.ok) return setError(r.error);
        onDone();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <DetailFields
        idPrefix="edit-member"
        initial={{ name: m.name, email: m.email ?? "", phone: m.phone ?? "", ratePercent: String(m.ratePercent), note: m.note ?? "" }}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="h-11" disabled={pending}>
          Save details
        </Button>
      </div>
    </form>
  );
}
