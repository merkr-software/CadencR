/**
 * A pool of `limit` request slots: `withSlot` runs `run` once a slot is free.
 *
 * For requests that each hold a connection to the local service for a whole
 * GitHub round trip: the browser allows only six connections per host, so a
 * shelf fetching all at once would stall every other API call behind it. A
 * request aborted while it waits leaves the queue at once, never taking a slot.
 */
export function requestSlots(
  limit: number,
): <T>(signal: AbortSignal | undefined, run: () => Promise<T>) => Promise<T> {
  let inFlight = 0;
  const queue: (() => void)[] = [];

  function acquire(signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted();
    if (inFlight < limit) {
      inFlight += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const position = queue.indexOf(granted);
        if (position >= 0) queue.splice(position, 1);
        reject(signal?.reason);
      };
      function granted() {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }
      queue.push(granted);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function release(): void {
    // A finishing request hands its slot straight to the next one in line.
    const next = queue.shift();
    if (next) next();
    else inFlight -= 1;
  }

  return async (signal, run) => {
    await acquire(signal);
    try {
      return await run();
    } finally {
      release();
    }
  };
}
