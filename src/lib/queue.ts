/** A task refused because the queue already has `maxWaiting` tasks waiting their turn. */
export class QueueFullError extends Error {
  constructor() {
    super("The queue is full.");
    this.name = "QueueFullError";
  }
}

/**
 * Runs at most `limit` tasks at once; the rest wait their turn in order. A failing task frees its
 * place like any other. Used to keep full-size photo processing from exhausting the server's memory.
 *
 * `maxWaiting` caps the line: a task that would be the (maxWaiting + 1)th one waiting is refused at once with
 * QueueFullError, and never runs. Without it the line has no end.
 *
 * A finishing task hands its place straight to the next one waiting (the count never dips in between), so a task
 * arriving at that moment can't slip in ahead and make one more than `limit` run.
 */
export function limitConcurrency(limit: number, { maxWaiting = Infinity }: { maxWaiting?: number } = {}) {
  let active = 0;
  const waiting: (() => void)[] = [];
  const run = async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      if (waiting.length >= maxWaiting) throw new QueueFullError();
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
  return Object.assign(run, {
    /** True when a new task would be refused now (the line is at maxWaiting). */
    full: () => active >= limit && waiting.length >= maxWaiting,
  });
}
