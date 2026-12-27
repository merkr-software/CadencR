import { useCallback } from "react";
import { useCadencr } from "@cadencr/tab-sdk/react";

import { asPageError } from "./errors";
import { keptByName } from "./shared";

export interface Act {
  /** The action on its way, by the name it was run with. */
  busy: string | null;
  /**
   * Runs `work` unless another action is on its way. A failure is said in a
   * toast titled `failure`, unless the user stopped it; resolves whether it worked.
   */
  run: (name: string, failure: string, work: () => Promise<unknown>) => Promise<boolean>;
}

const useBusy = keptByName<string | null>(null);

/**
 * One action at a time about `subject`, also for who left while it ran and
 * came back: what was sent once is never sent twice.
 */
export function useAct(subject: string): Act {
  const client = useCadencr();
  const [busy, setBusy, busyNow] = useBusy(subject);
  const run = useCallback<Act["run"]>(
    async (name, failure, work) => {
      // A second press can come before the button is drawn disabled.
      if (busyNow() !== null) return false;
      setBusy(name);
      try {
        await work();
        return true;
      } catch (error) {
        const { kind, message } = asPageError(error);
        if (kind !== "declined")
          void client.ui.toast({ title: failure, description: message, variant: "error" });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [busyNow, client, setBusy],
  );
  return { busy, run };
}

/** Opens an address in the browser. */
export function useOpenLink(): (url: string) => void {
  const client = useCadencr();
  return useCallback(
    (url: string) => {
      client.ui.openExternal(url).catch((error: unknown) => {
        const { message } = asPageError(error);
        void client.ui.toast({
          title: "The link could not be opened",
          description: message,
          variant: "error",
        });
      });
    },
    [client],
  );
}
