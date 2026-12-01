/**
 * The background worker (Phase 5 spec, decisions 7 and 8): every WORKER_INTERVAL_SECONDS it releases expired holds,
 * sends the queued emails and prunes old junk webhook rows. One bad run is logged and the loop carries on.
 * SIGTERM and SIGINT finish the current run, disconnect from the database and exit.
 *   npm run worker
 */
import { prisma } from "@/lib/db";
import { env } from "@/env";
import { transportFromEnv } from "@/modules/email/transport";
import { releaseExpiredOrders } from "@/modules/worker/expiry";
import { sendDueEmails } from "@/modules/worker/outbox";
import { pruneBadSignatureEvents } from "@/modules/worker/prune";

const name = (e: unknown) => (e instanceof Error ? e.name : "unknown error");

/** One pass: each step is guarded alone, so a failing step never stops the next. */
export async function runOnce(transport = transportFromEnv(), now = new Date()): Promise<void> {
  const parts: string[] = [];
  try {
    const r = await releaseExpiredOrders(now);
    parts.push(r.skipped ? "expiry skipped (another worker holds the lock)" : `released ${r.released}${r.failed ? `, ${r.failed} failed` : ""}`);
  } catch (e) {
    console.error(`[worker] expiry run failed: ${name(e)}`);
  }
  try {
    const r = await sendDueEmails(now, transport);
    parts.push(`emails sent ${r.sent}, retrying ${r.retrying}, failed ${r.failed}`);
  } catch (e) {
    console.error(`[worker] email run failed: ${name(e)}`);
  }
  try {
    const n = await pruneBadSignatureEvents(now);
    if (n) parts.push(`pruned ${n} old bad-signature events`);
  } catch (e) {
    console.error(`[worker] pruning failed: ${name(e)}`);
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
