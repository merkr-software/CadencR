/** Requests in flight to one machine from fan-out reads (one per sidebar row). */
const MAX_CONCURRENT_PER_MACHINE = 4;

interface MachineQueue {
  active: number;
  waiting: (() => void)[];
}

const queues = new Map<string, MachineQueue>();

/**
 * Run a read on another machine once fewer than four are in flight there:
 * opening a sidebar of many remote rows asks for their summaries a few at a
 * time instead of all at once against that machine's per-device rate limit.
 */
export async function limitMachineRequest<T>(nodeId: string, run: () => Promise<T>): Promise<T> {
  let queue = queues.get(nodeId);
  if (!queue) {
    queue = { active: 0, waiting: [] };
    queues.set(nodeId, queue);
  }
  if (queue.active < MAX_CONCURRENT_PER_MACHINE) {
    queue.active += 1;
  } else {
    // A finishing request hands its slot over: `active` stays counted.
    const waiting = queue.waiting;
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await run();
  } finally {
    const next = queue.waiting.shift();
    if (next) {
      next();
    } else {
      queue.active -= 1;
      if (queue.active === 0) queues.delete(nodeId);
    }
  }
}
