import { toCadencrError, type CadencrError } from "./errors.js";
import type { ExecProcess } from "./protocol.js";
import type { Requester } from "./requester.js";
import type { CadencrStreams } from "./streams.js";

export interface ExecWatchOptions {
  /** The list could not be read or followed. Without it, errors go to the
   *  client's `onError` listeners. */
  onError?: (error: CadencrError) => void;
}

/**
 * The commands a page keeps running: those `tab.json` declares `long_running`
 * (docs/CUSTOM_TABS.md §11.5). Cadencr owns them, so they outlive a reload of
 * the page; read `list` or `watch` at start-up rather than start them again.
 */
export interface CadencrProcesses {
  /**
   * Start `program` and leave it running. Resolves once it is started, which
   * does not mean it is ready: read its `output`, or try what it serves.
   */
  start(program: string, args?: string[]): Promise<ExecProcess>;
  /** Running and recently ended, newest first. */
  list(): Promise<ExecProcess[]>;
  /** Resolves once the process and everything it started are gone. */
  stop(id: string): Promise<void>;
  /** Calls `listener` with the list now, then every time it changes, output
   *  included. Returns what stops it. */
  watch(listener: (processes: ExecProcess[]) => void, options?: ExecWatchOptions): () => void;
}

/** Stopping waits for the process, 8 s at most in the service. */
const STOP_TIMEOUT_MS = 15_000;

export function createProcesses(
  send: Requester,
  streams: CadencrStreams,
  reportError: (error: CadencrError) => void,
): CadencrProcesses {
  const list = (): Promise<ExecProcess[]> => send("exec.list", {});
  return {
    start: (program, args = []) => send("exec.start", { program, args }),
    list,
    stop: async (id) => {
      await send("exec.stop", { id }, STOP_TIMEOUT_MS);
    },
    watch(listener, { onError = reportError } = {}) {
      let active = true;
      let reading = false;
      let stale = false;
      // One read at a time: the last one always starts after the last change.
      const refresh = async (): Promise<void> => {
        stale = true;
        if (reading) return;
        reading = true;
        while (stale && active) {
          stale = false;
          try {
            const processes = await list();
            if (active) listener(processes);
          } catch (error) {
            if (active) onError(toCadencrError(error));
          }
        }
        reading = false;
      };
      const changed = (): void => void refresh();
      const subscription = streams.subscribe("exec.processes", changed, {
        onResync: changed,
        onError,
      });
      changed();
      return () => {
        active = false;
        subscription.unsubscribe();
      };
    },
  };
}
