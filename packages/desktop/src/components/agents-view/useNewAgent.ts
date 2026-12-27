import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCreateFeature } from "@/api/generated";
import { toastError } from "@/lib/api-errors";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { translateUi } from "@/lib/i18n/ui";
import type { AgentsData } from "./useAgentsData";

export interface NewAgent {
  /** The last agent created here: its message field takes the focus. */
  newId: number | null;
  isCreating: boolean;
  create: (projectId: number) => void;
}

/** Start an agent without leaving the page: it takes a pane, ready to be written to. */
export function useNewAgent({ features }: AgentsData, goTo: (id: number) => void): NewAgent {
  const queryClient = useQueryClient();
  const [newId, setNewId] = useState<number | null>(null);
  // Created, but not in the list yet: a pane needs the conversation's record.
  const [awaitedId, setAwaitedId] = useState<number | null>(null);
  const { mutate, isPending } = useCreateFeature({
    mutation: {
      onSuccess: async ({ id }) => {
        setNewId(id);
        setAwaitedId(id);
        await invalidateFeatureLists(queryClient);
      },
      onError: (error) =>
        toastError(error, translateUi("agents.view.add.failed", "Could not create the agent")),
    },
  });
  const hasArrived = awaitedId !== null && features.has(awaitedId);
  useEffect(() => {
    if (awaitedId === null || !hasArrived) return;
    setAwaitedId(null);
    goTo(awaitedId);
  }, [awaitedId, goTo, hasArrived]);
  return useMemo(
    () => ({
      newId,
      isCreating: isPending,
      create: (projectId) => mutate({ data: { project_id: projectId, type: "ws-session" } }),
    }),
    [isPending, mutate, newId],
  );
}
