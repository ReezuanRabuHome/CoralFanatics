/**
 * The background worker (Phase 5 spec, decisions 7 and 8): every WORKER_INTERVAL_SECONDS it releases expired holds,
 * sends the queued emails and prunes old junk webhook rows and sign-in attempts older than 30 days, and request limits a day past their window. One bad run is logged and the loop carries on.
 * Each run ends by writing its heartbeat (the `workerHeartbeat` setting: when, and what it did), which the System
 * page, the Overview and /api/health read (src/modules/worker/heartbeat.ts).
 * SIGTERM and SIGINT finish the current run, disconnect from the database and exit.
 *   npm run worker
 */
import { prisma } from "@/lib/db";
import { env } from "@/env";
import { logTransportWarning, transportFromEnv } from "@/modules/email/transport";
import { releaseExpiredOrders } from "@/modules/worker/expiry";
import { WORKER_RUN_LOCK, withWorkerLock } from "@/modules/worker/lock";
import { sendDueEmails } from "@/modules/worker/outbox";
import { recordHeartbeat } from "@/modules/worker/heartbeat";
import { clearEndedHoldKeys, pruneBadSignatureEvents, pruneLoginFailures, pruneRequestLimits } from "@/modules/worker/prune";

const name = (e: unknown) => (e instanceof Error ? e.name : "unknown error");

/**
 * One pass, inside the whole run's lock (WORKER_RUN_LOCK): while another worker is running, this run is skipped.
 * Each step is guarded alone, so a failing step never stops the next, and each step reads the clock when
 * it starts (`clock`), so a slow step never leaves the next working from a stale time.
 */
export async function runOnce(transport = transportFromEnv(), clock: () => Date = () => new Date()): Promise<void> {
  const ran = await withWorkerLock(() => steps(transport, clock), WORKER_RUN_LOCK);
  if (ran.skipped) console.info("[worker] run skipped: another worker is running");
}

async function steps(transport: ReturnType<typeof transportFromEnv>, clock: () => Date): Promise<void> {
  const parts: string[] = [];
  const failedSteps: string[] = [];
  let released = 0;
  let sent = 0;
  try {
    const r = await releaseExpiredOrders(clock());
    if (!r.skipped) released = r.released;
    parts.push(r.skipped ? "expiry skipped (another worker holds the lock)" : `released ${r.released}${r.failed ? `, ${r.failed} failed` : ""}`);
  } catch (e) {
    failedSteps.push("expiry");
    console.error(`[worker] expiry run failed: ${name(e)}`);
  }
  try {
    const r = await sendDueEmails(clock(), transport);
    sent = r.sent;
    parts.push(`emails sent ${r.sent}, retrying ${r.retrying}, failed ${r.failed}${r.cancelled ? `, ${r.cancelled} skipped (customer anonymised)` : ""}`);
  } catch (e) {
    failedSteps.push("emails");
    console.error(`[worker] email run failed: ${name(e)}`);
  }
  try {
    const n = await pruneBadSignatureEvents(clock());
    if (n) parts.push(`pruned ${n} old bad-signature events`);
  } catch (e) {
    failedSteps.push("webhook pruning");
    console.error(`[worker] pruning failed: ${name(e)}`);
  }
  try {
    const n = await pruneLoginFailures(clock());
    if (n) parts.push(`pruned ${n} old sign-in attempts`);
  } catch (e) {
    failedSteps.push("sign-in pruning");
    console.error(`[worker] pruning sign-in attempts failed: ${name(e)}`);
  }
  try {
    const n = await pruneRequestLimits(clock());
    if (n) parts.push(`pruned ${n} old request limits`);
  } catch (e) {
    failedSteps.push("request-limit pruning");
    console.error(`[worker] pruning request limits failed: ${name(e)}`);
  }
  try {
    const n = await clearEndedHoldKeys();
    if (n) parts.push(`cleared the visitor key on ${n} ended orders`);
  } catch (e) {
    failedSteps.push("visitor keys");
    console.error(`[worker] clearing ended orders' visitor keys failed: ${name(e)}`);
  }
  // The heartbeat: a run that reached here counts as a run, even with a failed step (ok: false says so).
  try {
    await recordHeartbeat({ at: clock(), ok: failedSteps.length === 0, released, sent, failedSteps }, prisma);
  } catch (e) {
    console.error(`[worker] recording the heartbeat failed: ${name(e)}`);
  }
  console.info(`[worker] run done: ${parts.join("; ") || "nothing to report"}`);
}

async function main() {
  const intervalMs = env.WORKER_INTERVAL_SECONDS * 1000;
  const transport = transportFromEnv();
  let stopping = false;
  let wake: (() => void) | null = null;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info(`[worker] ${signal} received: finishing the current run, then stopping`);
    wake?.();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  console.info(`[worker] started: every ${env.WORKER_INTERVAL_SECONDS}s, email transport ${env.EMAIL_TRANSPORT}`);
  const warning = logTransportWarning(env.NODE_ENV, env.EMAIL_TRANSPORT);
  if (warning) console.warn(warning);
  while (!stopping) {
    await runOnce(transport).catch((e) => console.error(`[worker] run failed: ${name(e)}`));
    if (stopping) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, intervalMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    wake = null;
  }
  await prisma.$disconnect();
  console.info("[worker] stopped");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(`[worker] could not start: ${name(e)}`);
    process.exit(1);
  },
);
