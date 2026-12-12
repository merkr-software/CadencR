import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useListVirtualSkills, type VirtualSkillPayload } from "@/api/generated";
import {
  AUTO_MACHINE,
  applyVirtualSkillConfig,
  EMPTY_VIRTUAL_SKILL_CONFIG,
  hasVirtualSkillParameters,
  virtualSkillCommandOf,
  type VirtualSkillConfig,
} from "@/lib/virtual-skill-config";
import { resolveSkillMachine, type SkillPlacementContext } from "./resolve-skill-machine";

export type VirtualSkillWizardState =
  | { status: "none" }
  | { status: "loading"; command: string }
  | { status: "error"; command: string; error: unknown }
  | {
      status: "ready";
      skill: VirtualSkillPayload;
      config: VirtualSkillConfig;
      setConfig: (config: VirtualSkillConfig) => void;
      /** What Auto needs; Auto is offered only with a project. */
      placement: SkillPlacementContext;
    };

export interface VirtualSkillWizard {
  state: VirtualSkillWizardState;
  /**
   * The outgoing prompt with the pinned configuration written into it. With
   * Auto it asks for a machine first, so it returns a promise that rejects
   * (after telling why) when none fits; otherwise it answers at once.
   */
  decorate: (text: string) => string | Promise<string>;
  /**
   * The prompt to schedule with the pinned configuration written into it:
   * Auto stays `--machine=auto`, resolved by the service at each run.
   */
  decorateScheduled: (text: string) => string;
}

/**
 * The skill wizard of a composer: which configurable `/cadencr:*` skill the
 * draft invokes and what the user pinned for it. Each skill keeps its last
 * configuration for the composer's lifetime, so a failed send, a recalled
 * prompt or a second run starts from the same choices.
 */
export function useVirtualSkillWizard(
  text: string,
  placement: SkillPlacementContext = {},
): VirtualSkillWizard {
  const queryClient = useQueryClient();
  const command = virtualSkillCommandOf(text);
  // Static and tiny: fetched once per app session, ahead of the first skill, so
  // typing `/cadencr:r…` never mounts a loading tray that a partial name drops.
  const catalog = useListVirtualSkills({ query: { staleTime: Infinity } });
  const [stored, setStored] = useState<Readonly<Record<string, VirtualSkillConfig>>>({});
  const config = (command && stored[command]) || EMPTY_VIRTUAL_SKILL_CONFIG;
  const setConfig = useCallback(
    (next: VirtualSkillConfig): void => {
      if (command) setStored((current) => ({ ...current, [command]: next }));
    },
    [command],
  );
  const skill = command ? catalog.data?.find((entry) => entry.command === command) : undefined;
  const configurable = skill && hasVirtualSkillParameters(skill) ? skill : undefined;

  // Read at send time: the send runner keeps a stable callback.
  const latest = useRef({ skill: configurable, config, placement });
  latest.current = { skill: configurable, config, placement };
  const decorate = useCallback(
    (outgoing: string): string | Promise<string> => {
      const { skill: current, config: pinned, placement: context } = latest.current;
      if (!current || virtualSkillCommandOf(outgoing) !== current.command) return outgoing;
      if (pinned.machine !== AUTO_MACHINE)
        return applyVirtualSkillConfig(outgoing, current, pinned);
      return resolveSkillMachine(queryClient, current, pinned, context).then((resolved) =>
        applyVirtualSkillConfig(outgoing, current, resolved),
      );
    },
    [queryClient],
  );
  const decorateScheduled = useCallback((outgoing: string): string => {
    const { skill: current, config: pinned } = latest.current;
    if (!current || virtualSkillCommandOf(outgoing) !== current.command) return outgoing;
    return applyVirtualSkillConfig(outgoing, current, pinned, { scheduled: true });
  }, []);
  const { projectId, providerId } = placement;
  const placementContext = useMemo(() => ({ projectId, providerId }), [projectId, providerId]);

  const state = useMemo((): VirtualSkillWizardState => {
    if (command == null) return { status: "none" };
    if (catalog.isError) return { status: "error", command, error: catalog.error };
    if (catalog.isLoading) return { status: "loading", command };
    // `/cadencr:side` and unknown names are not in the catalog.
    if (!configurable) return { status: "none" };
    return {
      status: "ready",
      skill: configurable,
      config,
      setConfig,
      placement: placementContext,
    };
  }, [
    catalog.error,
    catalog.isError,
    catalog.isLoading,
    command,
    config,
    configurable,
    placementContext,
    setConfig,
  ]);

  return useMemo(
    () => ({ state, decorate, decorateScheduled }),
    [decorate, decorateScheduled, state],
  );
}
