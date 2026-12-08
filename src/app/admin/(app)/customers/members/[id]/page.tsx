import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Pill } from "@/components/StatusBadge";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { renewalEnd } from "@/modules/memberships/rules";
import { getMember, memberSections } from "@/modules/memberships/service";
import { sgDay } from "@/modules/shared/table-query";
import { PaymentPill } from "../../../pills";
import { placedAt } from "../../../orders/format";
import { DETAILS_REMOVED, memberDay, STATE_LABEL, STATE_TONE } from "../format";
import { MemberActions } from "./MemberActions";

export const metadata: Metadata = { title: "Member" };

export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("customers.view");
  const r = await getMember(actor, (await params).id);
  if (!r.ok) notFound();
  const m = r.member;
  const [manage, coverage, pdpa] = await Promise.all([
    isActorAllowed(actor, "members.manage"),
    isActorAllowed(actor, "members.coverage"),
    isActorAllowed(actor, "customers.pdpa"),
  ]);
  const sections = coverage && !m.detailsRemoved ? await memberSections() : [];
  const today = sgDay(new Date());
  const renewTo = renewalEnd({ startsOn: m.startsOn, endsOn: m.endsOn, ended: m.endReason !== null }, today);

  return (
    <div className="mx-auto max-w-[1200px]">
      <Link href="/admin/customers/members" className="-my-2 inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Members
      </Link>
      <h1 className="mt-2 font-heading text-[30px] leading-tight font-medium break-words">{m.detailsRemoved ? DETAILS_REMOVED : m.name}</h1>
      <p className="mt-1 text-fg-2">
        {m.ratePercent}% off {m.covers === "Everything" ? "everything" : m.covers}
      </p>

      {m.detailsRemoved && (
        <p className="mt-4 rounded-[10px] border border-line bg-surface-3 p-4">
          The member&apos;s name, email, phone and note were removed. The code stays retired; the rate, dates and orders are kept.
        </p>
      )}

      <dl className="mt-5 grid grid-cols-2 gap-x-8 gap-y-3 rounded-[10px] border border-line bg-surface-2 px-5 py-4 sm:flex sm:flex-wrap">
        <div>
          <dt className="text-xs text-fg-2">Code</dt>
          <dd className="mt-1 font-mono font-semibold" data-member-current-code="">
            {m.code}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-2">Status</dt>
          <dd className="mt-1" data-member-state="">
            <Pill tone={STATE_TONE[m.state]}>{STATE_LABEL[m.state]}</Pill>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-2">Starts</dt>
          <dd className="mt-1 font-semibold">{memberDay(m.startsOn)}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-2">Ends</dt>
          <dd className="mt-1 font-semibold" data-member-ends="">
            {memberDay(m.endsOn)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-2">Paid orders</dt>
          <dd className="tabular mt-1 font-semibold">{m.orders}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-2">Saved</dt>
          <dd className="tabular mt-1 font-semibold">{formatPrice(m.savedCents)}</dd>
        </div>
      </dl>
      {m.endReason && <p className="mt-3 text-fg-2">Ended early: {m.endReason}</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Orders with the code</CardTitle>
            </CardHeader>
            {m.orderList.length === 0 ? (
              <p className="px-5 py-4 text-fg-2">No orders yet.</p>
            ) : (
              <ul className="divide-y divide-line" aria-label="Orders with the code">
                {m.orderList.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2">
                    <Link href={`/admin/orders/${o.number}`} className="tabular inline-flex min-h-11 items-center font-semibold hover:underline">
                      {o.number}
                    </Link>
                    <span className="text-[13px] text-fg-2">
                      {placedAt(o.placedAt)}
                      {o.code && (
                        <>
                          {" · "}
                          <span className="font-mono">{o.code}</span>
                        </>
                      )}
                    </span>
                    <PaymentPill v={o.paymentStatus as Parameters<typeof PaymentPill>[0]["v"]} />
                    <span className="tabular ml-auto font-semibold">−{formatPrice(o.discountCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {!m.detailsRemoved && (
            <Card className="p-5">
              <CardTitle>Contact</CardTitle>
              <p className="mt-3">{m.name}</p>
              {m.email && <p className="break-all text-fg-2">{m.email}</p>}
              {m.phone && (
                <a href={`tel:${m.phone}`} className="inline-flex min-h-11 items-center text-fg-2 hover:underline">
                  {m.phone}
                </a>
              )}
              <p className="mt-3 text-xs text-fg-2">Staff note</p>
              <p className="mt-1 whitespace-pre-wrap">{m.note || "None."}</p>
            </Card>
          )}

          <Card className="p-5" data-member-past-codes="">
            <CardTitle>Past codes</CardTitle>
            {m.pastCodes.length === 0 ? (
              <p className="mt-3 text-fg-2">None. A changed code is kept here and never given out again.</p>
            ) : (
              <ul className="mt-3 space-y-1 font-mono">
                {m.pastCodes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            )}
          </Card>

          {(manage || coverage || pdpa) && (
            <Card className="p-5">
              <section aria-label="Membership actions">
                <CardTitle>Change the membership</CardTitle>
                <MemberActions
                  member={{
                    id: m.id,
                    code: m.code,
                    name: m.name,
                    email: m.email,
                    phone: m.phone,
                    note: m.note,
                    ratePercent: m.ratePercent,
                    state: m.state,
                    detailsRemoved: m.detailsRemoved,
                    coverage: m.coverage,
                    renewTo: memberDay(renewTo),
                  }}
                  can={{ manage, coverage, pdpa }}
                  sections={sections}
                />
              </section>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
