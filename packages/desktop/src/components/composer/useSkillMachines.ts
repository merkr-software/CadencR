import { useMemo, useState } from "react";
import { useListMeshNodes } from "@/api/generated";
import { usePlacement, type PlacementState } from "@/hooks/usePlacement";
import { skillMachineOptions, type SkillMachineOption } from "@/lib/virtual-skill-machines";
import type { SkillPlacementContext } from "./resolve-skill-machine";

export type SkillMachines =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | {
      status: "ready";
      options: SkillMachineOption[];
      refresh: () => void;
      /** Auto is offered (the composer has a project). */
      autoOffered: boolean;
      /** Auto's ranking: it orders the options and explains the excluded ones. */
      placement: PlacementState;
    };

/**
 * The machines of the mesh, ordered for the skill wizard by Auto's ranking
 * when it answered, with what each says about the pinned provider. Refreshed
 * when the picker opens: a peer's online state changes while the wizard sits
 * there. Auto is asked (a fan-out to every peer) only once the picker opened
 * or while Auto or another machine is picked, never for a draft that runs
 * here.
 */
export function useSkillMachines(
  enabled: boolean,
  providerId: string | undefined,
  context: SkillPlacementContext,
  machine: string | undefined,
): SkillMachines {
  const query = useListMeshNodes({ query: { enabled, staleTime: 30_000 } });
  const [opened, setOpened] = useState(false);
  const placementProvider = providerId ?? context.providerId;
  const autoOffered = context.projectId !== undefined;
  const multiple = (query.data?.length ?? 0) > 1;
  const wanted = opened || machine !== undefined;
  const placement = usePlacement(
    context.projectId,
    placementProvider,
    enabled && autoOffered && multiple && wanted,
  );
  const { data, error, isError, refetch } = query;
  return useMemo((): SkillMachines => {
    if (isError) return { status: "error", error };
    if (!data) return { status: "loading" };
    const refresh = (): void => {
      setOpened(true);
      void refetch();
      if (placement.status === "error") placement.retry();
    };
    const answer = placement.status === "ready" ? placement.answer : undefined;
    return {
      status: "ready",
      options: skillMachineOptions(data, providerId, answer),
      refresh,
      autoOffered,
      placement,
    };
  }, [autoOffered, data, error, isError, placement, providerId, refetch]);
}
