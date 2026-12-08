/**
 * Launch day: clears the pre-launch test orders from the one server's database, keeping the catalogue, photos,
 * outlets, staff, settings and audit log (src/modules/launch/clear-test-orders.ts says exactly what goes and what
 * is put back). docs/runbooks/launch-switch.md has the whole switch.
 *   npm run launch:clear-test-orders                                                          (dry run: changes nothing)
 *   npm run launch:clear-test-orders -- --confirm --i-understand-these-are-test-orders        (clears, in one transaction)
 *   dc run --rm worker npm run launch:clear-test-orders [-- …]                                (on the server)
 * Refuses while HITPAY_API_BASE is HitPay's live service, or when any order has a payment on it. Every order in the
 * database is cleared, so --i-understand-these-are-test-orders is required too: run it before the first real order.
 */
import { env } from "@/env";
import { prisma } from "@/lib/db";
import { previewClear, runClear, type ClearPlan } from "@/modules/launch/clear-test-orders";
import { DETAILS_REMOVED } from "@/modules/memberships/rules";
import { isMain } from "./cli-args";

const CONFIRM = "--confirm";
const UNDERSTAND = "--i-understand-these-are-test-orders";
const USAGE = `Usage: npm run launch:clear-test-orders                 (dry run, changes nothing)
       npm run launch:clear-test-orders -- ${CONFIRM} ${UNDERSTAND}`;

/** A membership's Singapore day (stored as a date at UTC midnight): `1 Jan 2026`. */
const day = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const list = (xs: string[], max = 20) => (xs.length > max ? `${xs.slice(0, max).join(", ")} and ${xs.length - max} more` : xs.join(", "));

function report(p: ClearPlan, log: (line: string) => void, done: boolean): void {
  const will = done ? "Removed" : "Would remove";
  const back = done ? "Put back" : "Would put back";
  const byStatus = new Map<string, number>();
  for (const o of p.orders) byStatus.set(`${o.status}/${o.paymentStatus}`, (byStatus.get(`${o.status}/${o.paymentStatus}`) ?? 0) + 1);
  log(`${will}:`);
  log(`  ${p.orders.length} orders${p.orders.length ? ` (${list(p.orders.map((o) => o.number))})` : ""}`);
  for (const [k, n] of [...byStatus].sort()) log(`    ${n} × ${k.toLowerCase().replace("/", ", payment ").replaceAll("_", " ")}`);
  const c = p.counts;
  log(`  ${c.orderItems} order lines, ${c.payments} payments, ${c.paymentEvents} webhook rows, ${c.reservations} stock holds`);
  log(`  ${c.history} status history rows, ${c.notes} order notes, ${c.movesDone} "moved" marks, ${c.emails} order emails`);
  log(`  ${c.customers} customers, ${c.addresses} addresses, ${c.carts} carts`);
  log(`${back}:`);
  log(
    `  ${p.coralsBack.length} corals to Available${p.coralsBack.length ? `: ${list(p.coralsBack.map((x) => `${x.code} (${x.from.toLowerCase()}, ${x.number})`))}` : ""}`,
  );
  log(`  ${p.stockBack.length} stock rows${p.stockBack.length ? ":" : ""}`);
  for (const s of p.stockBack)
    log(
      `    ${s.label}: ${[s.restore ? `+${s.restore} on the shelf` : "", s.unreserve ? `${s.unreserve} released from holds` : ""].filter(Boolean).join(", ")}`,
    );
  if (p.stockToRecount.length) {
    log("Count again by hand (counted after a test sale, so not changed here):");
    for (const s of p.stockToRecount) log(`  ${s.label} (test orders ${list(s.numbers)})`);
  }
  if (p.coralsLost.length) {
    log("Marked lost when a test order was cancelled (left as they are; the Owner can Undo on the coral if it is fine):");
    log(`  ${list(p.coralsLost.map((x) => `${x.code} (${x.number})`))}`);
  }
  if (p.unrecognisedPayments.length) log(`Check: these orders have a payment whose checkout address isn't HitPay's sandbox: ${list(p.unrecognisedPayments)}`);
  const k = p.kept;
  log(
    `Kept: ${k.products} products and species, ${k.corals} corals, ${k.photos} photos, ${k.inboxPhotos} inbox photos, ${k.outlets} outlets, ${k.users} staff accounts, ${k.memberships} memberships with their codes, ${k.auditRows} audit log rows, the settings.`,
  );
  if (p.memberships.length) {
    log("Memberships kept (end any test membership in the admin before launch):");
    for (const m of p.memberships)
      log(`  ${m.code}, ${m.detailsRemoved ? DETAILS_REMOVED : (m.name ?? "no name")}, ${day(m.startsOn)} to ${day(m.endsOn)}${m.ended ? ", ended" : ""}`);
  }
  if (p.nextOrderNumber) log(`The next order number stays CF-${p.nextOrderNumber}.`);
}

export async function main(argv: string[], opts: { hitpayApiBase?: string; log?: (line: string) => void } = {}): Promise<number> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const unknown = argv.filter((a) => a !== CONFIRM && a !== UNDERSTAND);
  if (unknown.length) {
    log(`Unknown option: ${unknown.join(" ")}\n${USAGE}`);
    return 1;
  }
  const confirm = argv.includes(CONFIRM);
  if (confirm && !argv.includes(UNDERSTAND)) {
    log(`Refused: every order in this database will be deleted. Add ${UNDERSTAND} once you are sure none is real.\n${USAGE}`);
    return 1;
  }
  const hitpayApiBase = opts.hitpayApiBase ?? env.HITPAY_API_BASE;
  try {
    const plan = confirm ? await runClear({ hitpayApiBase }) : await previewClear({ hitpayApiBase });
    if (plan.refusals.length) {
      log("Refused, nothing changed:");
      for (const r of plan.refusals) log(`  - ${r}`);
      if (!confirm) report(plan, log, false);
      return 1;
    }
    log(confirm ? "Test orders cleared." : "Dry run: nothing has changed.");
    report(plan, log, confirm);
    if (!confirm) log(`To clear them: npm run launch:clear-test-orders -- ${CONFIRM} ${UNDERSTAND}`);
    return 0;
  } catch (e) {
    log(`Clearing test orders failed, nothing changed: ${e instanceof Error ? e.message : "unknown error"}`);
    return 1;
  }
}

if (isMain("scripts/launch-clear-test-orders.ts")) main(process.argv.slice(2)).then((code) => prisma.$disconnect().then(() => process.exit(code)));
