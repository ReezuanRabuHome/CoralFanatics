import { Client } from "pg";
import { env } from "@/env";

/**
 * One run at a time across every worker process (Phase 5 spec, decision 7).
 *
 * The lock is a session-level advisory lock (`pg_try_advisory_lock`) taken on its own dedicated connection, not on a
 * pooled one. A session lock belongs to the connection, so on a shared pool it could be left behind on a connection
 * that goes back to the pool. On a dedicated connection it cannot leak: the run ends by unlocking and closing the
 * connection, and if the process dies (crash, SIGKILL, power) PostgreSQL drops the connection and releases the lock
 * with it. A transaction-level lock around only the claim would not do: it would be gone before the work starts.
 *
 * The work is idempotent anyway (releaseOrder is a no-op on an order already released), so the lock stops two
 * workers repeating each other's work and noise; it is not what keeps stock correct.
 */
export const WORKER_LOCK = [50_002, 1] as const;

/**
 * The whole run's lock (scripts/worker.ts): while one worker runs, another skips its run entirely (expiry, emails and
 * pruning). A different key from WORKER_LOCK, which the expiry step still takes as its own guard: a session lock is
 * only re-entrant on its own connection, so the two can't share a key.
 */
export const WORKER_RUN_LOCK = [50_002, 0] as const;

export async function withWorkerLock<T>(
  fn: () => Promise<T>,
  key: readonly [number, number] = WORKER_LOCK,
): Promise<{ skipped: true } | { skipped: false; value: T }> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  // A dropped connection mid-run must not crash the process; the lock is gone with it and the next run starts clean.
  client.on("error", () => {});
  await client.connect();
  try {
    const got = await client.query<{ got: boolean }>("SELECT pg_try_advisory_lock($1, $2) AS got", [key[0], key[1]]);
    if (!got.rows[0]?.got) return { skipped: true };
    try {
      return { skipped: false, value: await fn() };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1, $2)", [key[0], key[1]]).catch(() => {});
    }
  } finally {
    await client.end().catch(() => {});
  }
}
