/** PostgreSQL found a deadlock (40P01) and aborted this transaction. */
function isDeadlock(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: string }).code;
  const meta = JSON.stringify((e as { meta?: unknown }).meta ?? {});
  return code === "P2034" || code === "40P01" || meta.includes("40P01") || /deadlock detected/i.test(e.message);
}

/**
 * Runs a transaction, and once more if PostgreSQL aborted it for a deadlock (ADR 0006). Checkout, the payment webhook,
 * the orders service and Anonymise use it.
 */
export async function withDeadlockRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isDeadlock(e)) throw e;
    return fn();
  }
}
