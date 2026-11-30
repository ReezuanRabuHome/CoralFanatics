/**
 * Runs at most `limit` tasks at once; the rest wait their turn in order. A failing task frees its
 * place like any other. Used to keep full-size photo processing from exhausting the server's memory.
 */
export function limitConcurrency(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
