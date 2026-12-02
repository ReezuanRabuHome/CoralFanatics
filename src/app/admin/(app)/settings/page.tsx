import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { fulfilment, policies, siteUrl, store } from "@/config/placeholders";
import { DAYS, storeAddress, storeHoursLines } from "@/lib/stores";
import { env } from "@/env";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import { MAX_RECIPIENTS } from "@/modules/settings/notifications";
import { notificationSettings, paymentsStatus, staffPermissions } from "@/modules/settings/service";
import { allOutlets } from "@/modules/outlets/read";
import { windowsOfDay } from "@/modules/checkout/rules";
import { placedAtLong } from "../orders/format";
import { Notifications } from "./Notifications";
import { StaffPermissions } from "./StaffPermissions";

export const metadata: Metadata = { title: "Settings" };

/** A read-only fact and whether the owner has confirmed it ("to be confirmed" until then, Phase 8). */
type Fact = { label: string; value: string; confirmed?: boolean; setting?: boolean; note?: string };

const STORE_FACTS: Fact[] = [
  { label: "Shop name", value: store.name, confirmed: true },
  { label: "Website", value: siteUrl, confirmed: true },
  { label: "Legal entity", value: store.legalName },
  { label: "Phone", value: store.phone },
  { label: "Email", value: store.email },
  { label: "WhatsApp", value: store.whatsapp ?? "Not provided yet" },
  { label: "Social links", value: store.social.length ? store.social.map((s) => s.label).join(", ") : "Not provided yet" },
];

const FULFILMENT: Fact[] = [
  { label: fulfilment.collection.title, value: fulfilment.collection.detail, confirmed: true },
  { label: fulfilment.delivery.title, value: fulfilment.delivery.detail },
  { label: "Delivery times", value: fulfilment.deliverySlots.join(", ") },
  {
    label: "Delivery fee",
    value: `${formatPrice(fulfilment.deliveryFee.feeCents)}, free when the items total ${formatPrice(fulfilment.deliveryFee.freeFromCents)} or more`,
    confirmed: true,
  },
];

const POLICIES: Fact[] = [
  { label: "Livestock terms", value: policies.livestockTerms },
  { label: "GST", value: policies.priceNote, confirmed: true },
];

function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="divide-y divide-line">
      {facts.map((f) => (
        <div key={f.label} className="grid gap-1 py-3 sm:grid-cols-[180px_1fr] sm:gap-4">
          <dt className="text-fg-2">{f.label}</dt>
          <dd className="min-w-0 break-words">
            {f.value}
            {f.note && <span className="block text-[13px] text-fg-2">{f.note}</span>}
            {!f.setting && (
              <span className={cn("block text-[13px]", f.confirmed ? "text-fg-2" : "text-attention")}>{f.confirmed ? "Confirmed" : "To be confirmed"}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="mt-6" aria-labelledby={id}>
      <CardHeader>
        <CardTitle id={id}>{title}</CardTitle>
        {intro && <p className="mt-0.5 text-[13px] text-fg-2">{intro}</p>}
      </CardHeader>
      <div className="px-5 py-3">{children}</div>
    </Card>
  );
}

const sgTime = (d: Date) => `${placedAtLong(d)} (Singapore time)`;

export default async function SettingsPage() {
  const actor = await requirePermission("settings.manage");
  const [staff, notifications, payments, outlets] = await Promise.all([
    staffPermissions(actor),
    notificationSettings(actor),
    paymentsStatus(actor),
    allOutlets(),
  ]);
  // The outlets come from Settings → Outlets (the founding two were confirmed by the owner on 2 Dec 2026).
  const STORE: Fact[] = [
    ...STORE_FACTS.slice(0, 3),
    ...outlets.map((s) => ({
      label: s.name,
      value: `${storeAddress(s)}. ${storeHoursLines(s).join(". ")}.${s.active ? "" : " Closed."}`,
      setting: true,
      note: "Change it in Outlets.",
    })),
    ...STORE_FACTS.slice(3),
  ];
  if (!staff.ok) throw new Error(staff.error);
  if (!notifications.ok) throw new Error(notifications.error);
  if (!payments.ok) throw new Error(payments.error);

  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Settings</h1>
      <p className="mt-1 text-fg-2">What Staff may do, who gets the shop&apos;s emails, and how payments are set up.</p>

      <Section id="settings-staff" title="Staff permissions" intro="Owner and Developer can always do these. Changes apply on the Staff member's next page.">
        <StaffPermissions toggles={staff.toggles} />
      </Section>

      <Section
        id="settings-notifications"
        title="Notifications"
        intro="The shop's own emails: a new paid order, and an order that needs a look (paid twice, too late or the wrong amount)."
      >
        {notifications.recipients.length === 0 && (
          <p className="mb-3 rounded-[6px] border border-line bg-surface-3 px-3 py-2.5 text-[14px]" data-default-recipient="">
            None saved yet, so these emails go to the shop email in the placeholders file (“{store.email}”)
            {store.email.includes("@") ? "." : ", which isn't an address yet: they can't be delivered until you save one here."}
          </p>
        )}
        <Notifications recipients={notifications.recipients} max={MAX_RECIPIENTS} />
      </Section>

      <Section id="settings-payments" title="Payments" intro="HitPay. Read-only: the keys live in the server's settings, never on this screen.">
        <dl className="divide-y divide-line" data-payments="">
          <div className="grid gap-1 py-3 sm:grid-cols-[180px_1fr] sm:gap-4">
            <dt className="text-fg-2">Mode</dt>
            <dd>
              <span className={cn("font-semibold", payments.mode === "Sandbox" && "text-attention")}>{payments.mode}</span>
              <span className="block text-[13px] text-fg-2">
                {payments.mode === "Live" ? "Real payments, through " : "Test payments only, through "}
                {payments.host}
              </span>
            </dd>
          </div>
          <div className="grid gap-1 py-3 sm:grid-cols-[180px_1fr] sm:gap-4">
            <dt className="text-fg-2">API key</dt>
            <dd className={cn("font-semibold", !payments.keySet && "text-attention")}>{payments.keySet ? "Set ✓" : "Not set"}</dd>
          </div>
          <div className="grid gap-1 py-3 sm:grid-cols-[180px_1fr] sm:gap-4">
            <dt className="text-fg-2">Webhook salt</dt>
            <dd className={cn("font-semibold", !payments.saltSet && "text-attention")}>{payments.saltSet ? "Set ✓" : "Not set"}</dd>
          </div>
          <div className="grid gap-1 py-3 sm:grid-cols-[180px_1fr] sm:gap-4">
            <dt className="text-fg-2">Last webhook</dt>
            <dd>
              {payments.lastWebhook ? (
                <>
                  {sgTime(payments.lastWebhook.at)}
                  <span className="block text-[13px] text-fg-2">{payments.lastWebhook.status}</span>
                </>
              ) : (
                "None received yet"
              )}
            </dd>
          </div>
          <div className="grid gap-1 py-3 sm:grid-cols-[180px_1fr] sm:gap-4">
            <dt className="text-fg-2">Last refused webhook</dt>
            <dd>
              {payments.lastInvalid ? (
                <>
                  {sgTime(payments.lastInvalid.at)}
                  <span className="block text-[13px] text-fg-2">Its signature didn&apos;t match, so it was ignored.</span>
                </>
              ) : (
                "None"
              )}
            </dd>
          </div>
        </dl>
      </Section>

      <Section
        id="settings-store"
        title="Store details, fulfilment and policies"
        intro="Read-only for now. These come from the placeholders file until the owner confirms them; they become editable with the real content."
      >
        <h3 className="mt-1 font-semibold">Store details</h3>
        <Facts facts={STORE} />
        <h3 className="mt-4 font-semibold">Fulfilment</h3>
        <Facts
          facts={[
            ...FULFILMENT,
            ...outlets
              .filter((o) => o.active)
              .map((o) => {
                const day = DAYS.find((d) => o.hours[d]);
                return {
                  label: `Collection times at ${o.shortName}`,
                  value: day ? `${windowsOfDay(o.hours, day).join(" and ")} on the days it is open` : "No open days",
                  setting: true,
                  note: "From the outlet's opening hours: each day is split in two. Same-day collection closes 2 hours before a time ends.",
                };
              }),
            {
              label: "Checkout hold",
              value: `${env.HOLD_MINUTES} ${env.HOLD_MINUTES === 1 ? "minute" : "minutes"}`,
              setting: true,
              note: "Set on the server (HOLD_MINUTES).",
            },
          ]}
        />
        <h3 className="mt-4 font-semibold">Policies</h3>
        <Facts facts={POLICIES} />
      </Section>

      <Card className="mt-6">
        <Link href="/admin/settings/outlets" className="flex min-h-11 items-center gap-4 px-5 py-4 hover:bg-surface-3/50">
          <div className="flex-1">
            <p className="font-semibold">Outlets</p>
            <p className="text-[13px] text-fg-2">
              {outlets
                .filter((o) => o.active)
                .map((o) => o.name)
                .join(", ")}
              : add, edit, close or reopen an outlet, and its opening hours.
            </p>
          </div>
          <ChevronRight className="size-4 text-fg-3" aria-hidden />
        </Link>
      </Card>

      <Card className="mt-6">
        <Link href="/admin/settings/audit" className="flex min-h-11 items-center gap-4 px-5 py-4 hover:bg-surface-3/50">
          <div className="flex-1">
            <p className="font-semibold">Audit log</p>
            <p className="text-[13px] text-fg-2">Every change made in the admin: who, what and when.</p>
          </div>
          <ChevronRight className="size-4 text-fg-3" aria-hidden />
        </Link>
      </Card>
    </div>
  );
}
