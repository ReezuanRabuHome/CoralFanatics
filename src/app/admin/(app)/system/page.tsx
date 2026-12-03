import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { requirePermission } from "@/modules/auth/session";
import { systemStatus, UNPROCESSED_LIST } from "@/modules/system/service";
import { lastRunWords } from "@/modules/worker/heartbeat";
import { placedAtLong } from "../orders/format";

export const metadata: Metadata = { title: "System" };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-SG")} ${n === 1 ? one : many}`;

/** "45 minutes", "3 hours", "2 days" since the date. */
function age(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60_000));
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 48 * 60) return plural(Math.floor(minutes / 60), "hour");
  return plural(Math.floor(minutes / 1440), "day");
}

function Row({ label, children, warn }: { label: string; children: React.ReactNode; warn?: boolean }) {
  return (
    <div className="grid gap-1 py-3 sm:grid-cols-[220px_1fr] sm:gap-4">
      <dt className="text-fg-2">{label}</dt>
      <dd className={cn("min-w-0", warn && "font-semibold text-attention")}>{children}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <div className="px-5 py-1">{children}</div>
    </Card>
  );
}

const NOT_REACHABLE = "Not available: the database can't be reached.";

export default async function SystemPage() {
  const actor = await requirePermission("system.view");
  const now = new Date();
  const r = await systemStatus(actor, now);
  if (!r.ok) throw new Error(r.error);

  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">System</h1>
      <p className="mt-1 text-fg-2">How the shop&apos;s server is doing. Read-only.</p>

      <Section title="App">
        <dl className="divide-y divide-line">
          <Row label="Version">{r.version}</Row>
          <Row label="Built">{r.builtAt ? `${placedAtLong(r.builtAt)} (Singapore time)` : "Not known (development server)"}</Row>
          <Row label="Database" warn={!r.database.ok}>
            {r.database.ok ? `Healthy: answered in ${r.database.ms} ms` : "Not reachable"}
          </Row>
          <Row label="Backups">Set up with hosting in Phase 7.</Row>
        </dl>
      </Section>

      <Section title="Background worker and emails">
        <dl className="divide-y divide-line">
          {r.worker ? (
            <Row label="Worker" warn={!!r.worker.warning}>
              <span data-worker-state={r.worker.state}>{r.worker.warning ?? lastRunWords(r.worker.last!.at, now)}</span>
              {r.worker.last && (
                <span className="block text-[13px] font-normal text-fg-2">
                  {r.worker.warning ? `${lastRunWords(r.worker.last.at, now)}, ` : ""}
                  {placedAtLong(r.worker.last.at)} (Singapore time)
                  {r.worker.last.ok ? "" : `. A step failed in that run (${r.worker.last.failedSteps.join(", ") || "see the log"}): check dc logs worker.`}
                </span>
              )}
              {r.worker.warning && (
                <span className="block text-[13px] font-normal text-fg-2">
                  Check it with dc ps and dc logs --tail 20 worker; the incident runbook has the steps.
                </span>
              )}
            </Row>
          ) : (
            <Row label="Worker">{NOT_REACHABLE}</Row>
          )}
          {r.outbox ? (
            <>
              <Row
                label="Emails waiting to send"
                warn={r.outbox.pending > 0 && !!r.outbox.oldestPendingAt && now.getTime() - r.outbox.oldestPendingAt.getTime() > 15 * 60_000}
              >
                {r.outbox.pending === 0 ? "None" : `${plural(r.outbox.pending, "email")}, the oldest queued ${age(r.outbox.oldestPendingAt!, now)} ago`}
              </Row>
              <Row label="Emails that failed, last 7 days" warn={r.outbox.failed7d > 0}>
                {r.outbox.failed7d === 0 ? "None" : plural(r.outbox.failed7d, "email")}
              </Row>
            </>
          ) : (
            <Row label="Emails">{NOT_REACHABLE}</Row>
          )}
        </dl>
      </Section>

      <Section title="HitPay webhooks">
        {r.unprocessed && r.invalidSignatures ? (
          <>
            <dl className="divide-y divide-line">
              <Row label="Not processed after a try" warn={r.unprocessed.count > 0}>
                {r.unprocessed.count === 0 ? "None" : `${plural(r.unprocessed.count, "event")}: HitPay retries them; check the server log if they stay`}
              </Row>
              <Row label="Refused (signature didn't match)">
                {plural(r.invalidSignatures.day, "webhook")} in the last 24 hours · {plural(r.invalidSignatures.week, "webhook")} in the last 7 days
              </Row>
            </dl>
            {r.unprocessed.events.length > 0 && (
              <div className="mb-3 overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-[14px]">
                  <caption className="py-2 text-left text-[13px] text-fg-2">
                    {r.unprocessed.count > UNPROCESSED_LIST ? `The latest ${UNPROCESSED_LIST}` : "Each one"}, newest first
                  </caption>
                  <thead className="text-xs text-fg-2">
                    <tr className="border-b border-line">
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Order
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Received
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Event
                      </th>
                      <th scope="col" className="py-2 text-right font-medium">
                        Tries
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {r.unprocessed.events.map((e) => (
                      <tr key={e.id} data-unprocessed-event="">
                        <td className="py-2 pr-3">
                          {e.orderNumber ? (
                            <Link href={`/admin/orders/${e.orderNumber}`} className="link inline-flex min-h-11 items-center font-semibold">
                              {e.orderNumber}
                            </Link>
                          ) : (
                            <span className="text-fg-2">Unknown</span>
                          )}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">{placedAtLong(e.receivedAt)}</td>
                        <td className="py-2 pr-3">{e.eventType}</td>
                        <td className="tabular py-2 text-right">{e.attempts}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <p className="py-3 text-fg-2">{NOT_REACHABLE}</p>
        )}
      </Section>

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
