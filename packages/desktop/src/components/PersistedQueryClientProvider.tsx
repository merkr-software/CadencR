import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { IsRestoringProvider, QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { persistQueryClientRestore, type Persister } from "@tanstack/react-query-persist-client";
import { subscribePersistedQueries } from "@/lib/persist-query-cache";

interface PersistedQueryClientProviderProps {
  client: QueryClient;
  persister: Persister;
  /** A saved cache older than this is dropped instead of restored. */
  maxAge: number;
  /** Runs once the restore is over, whether or not something was restored. */
  onRestored: () => Promise<void>;
  children: ReactNode;
}

/**
 * TanStack's `PersistQueryClientProvider` (restore the saved cache first, hold
 * queries meanwhile, then keep it saved) with saves that wait for an idle main
 * thread and cost nothing per cache event: see `subscribePersistedQueries`.
 */
export function PersistedQueryClientProvider({
  client,
  persister,
  maxAge,
  onRestored,
  children,
}: PersistedQueryClientProviderProps): ReactElement {
  const [isRestoring, setIsRestoring] = useState(true);
  // Once per mount: StrictMode runs effects twice, a second restore would
  // overwrite what was fetched since the first.
  const restoreStarted = useRef(false);
  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    // Not caught: an unreadable saved cache was removed by the restore, the
    // failure reaches the renderer's global error report, and queries start.
    void persistQueryClientRestore({ queryClient: client, persister, maxAge })
      .then(onRestored)
      .finally(() => setIsRestoring(false));
  }, [client, maxAge, onRestored, persister]);
  useEffect(
    () => (isRestoring ? undefined : subscribePersistedQueries(client, persister)),
    [client, isRestoring, persister],
  );
  return (
    <QueryClientProvider client={client}>
      <IsRestoringProvider value={isRestoring}>{children}</IsRestoringProvider>
    </QueryClientProvider>
  );
}
