import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { discardWhenLeft } from "@/lib/provisional/leave";
import { createProvisional } from "@/lib/provisional/queries";
import type { AgentsData } from "./useAgentsData";

export interface NewAgent {
  /** The last agent created here: its message field takes the focus. */
  newId: number | null;
  isCreating: boolean;
  create: (projectId: number) => void;
}

/**
 * The agents created since the page opened. No list holds one before its first
 * prompt, so the page keeps them; those nothing was written in go with it.
 */
export function useAgentsCreatedHere(): {
  createdIds: readonly number[];
  addCreated: (id: number) => void;
} {
  const queryClient = useQueryClient();
  const [createdIds, setCreatedIds] = useState<readonly number[]>([]);
  const latest = useRef(createdIds);
  useEffect(() => {
    latest.current = createdIds;
  }, [createdIds]);
  useEffect(
    () => () => latest.current.forEach((id) => discardWhenLeft(queryClient, id)),
    [queryClient],
  );
  const addCreated = useCallback((id: number) => setCreatedIds((ids) => [...ids, id]), []);
  return { createdIds, addCreated };
}

/** Start an agent without leaving the page: it takes a pane, ready to be written to. */
export function useNewAgent(
  { features }: AgentsData,
  goTo: (id: number) => void,
  addCreated: (id: number) => void,
): NewAgent {
  const queryClient = useQueryClient();
  const [newId, setNewId] = useState<number | null>(null);
  // Created, but not in the page's data yet: a pane needs the conversation's record.
  const [awaitedId, setAwaitedId] = useState<number | null>(null);
  const { mutate, isPending } = useMutation({
    mutationFn: (projectId: number) => createProvisional(queryClient, { project_id: projectId }),
    onSuccess: ({ id }) => {
      addCreated(id);
      setNewId(id);
      setAwaitedId(id);
    },
    onError: (error, projectId) =>
      toastError(error, translateUi("agents.view.add.failed", "Could not create the agent"), {
        projectId,
      }),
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
      create: (projectId) => mutate(projectId),
    }),
    [isPending, mutate, newId],
  );
}
