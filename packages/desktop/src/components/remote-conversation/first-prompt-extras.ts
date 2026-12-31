import { toast } from "@/lib/toast";
import {
  agentCatalogQueryOptions,
  agentProfilesQueryOptions,
  type AgentProfilesResponse,
} from "@/api/agentRuntime";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import type { PendingFirstPrompt } from "@/lib/mesh/pending-first-prompt";
import { queryClient } from "@/lib/queryClient";

/** What the first prompt carries beyond its picks: resolved against the machine that runs it. */
export interface FirstPromptExtras {
  /** The profile to send with the prompt, when that machine has it. */
  claudeProfile: string | undefined;
  /** Turn Fast mode on there first; how (`supportsConfigInheritance`) follows its catalog. */
  fastMode: { supportsConfigInheritance: boolean } | null;
}

interface ExtrasContext {
  /** The machine's node id. */
  machine: string;
  machineName: string;
  projectPath: string;
  /** The provider the session runs, when the composer picked none. */
  currentProviderId: string | undefined;
  /** The model the session runs, when the composer picked none. */
  currentModelId: string | undefined;
}

const NONE: FirstPromptExtras = { claudeProfile: undefined, fastMode: null };

async function readOrReport<T>(read: () => Promise<T>, machineName: string): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    toastError(
      error,
      translateUi(
        "mesh.start.extrasUnchecked",
        "Couldn't check {{machine}}'s profiles and models: the first prompt goes without the profile or Fast mode",
        { machine: machineName },
      ),
    );
    return null;
  }
}

function resolveProfile(
  wanted: string,
  profiles: AgentProfilesResponse | null,
  machineName: string,
): string | undefined {
  if (!profiles) return undefined;
  if (profiles.profiles.some((profile) => profile.id === wanted)) return wanted;
  toast.info(
    translateUi(
      "mesh.start.profileMissing",
      "{{machine}} has no profile “{{profile}}”: the conversation uses its default profile there",
      { machine: machineName, profile: wanted },
    ),
  );
  return undefined;
}

/**
 * The profile and Fast mode picked here, as the machine that runs the
 * conversation can take them: a profile it has by that name, Fast mode when
 * its model offers it. Anything it can't take is said, never sent blindly.
 */
export async function resolveFirstPromptExtras(
  prompt: PendingFirstPrompt,
  context: ExtrasContext,
): Promise<FirstPromptExtras> {
  const { claudeProfile, fastMode } = prompt.settings;
  if (!claudeProfile && !fastMode) return NONE;
  const providerId = prompt.selection?.providerId ?? context.currentProviderId;
  const modelId = prompt.selection?.modelId ?? context.currentModelId;
  if (!providerId) return NONE;
  const { machine, projectPath } = context;
  // The same queries as the conversation's composer: one request, one cache.
  const catalog = await readOrReport(
    () => queryClient.fetchQuery(agentCatalogQueryOptions({ cwd: projectPath, machine })),
    context.machineName,
  );
  if (!catalog) return NONE;
  const provider = catalog.providers.find((item) => item.id === providerId);
  let profile: string | undefined;
  if (claudeProfile && provider?.profile_capability) {
    const profiles = await readOrReport(
      () => queryClient.fetchQuery(agentProfilesQueryOptions(providerId, projectPath, machine)),
      context.machineName,
    );
    profile = resolveProfile(claudeProfile, profiles, context.machineName);
  } else if (claudeProfile) {
    toast.info(
      translateUi(
        "mesh.start.profilesUnsupported",
        "This agent has no profiles on {{machine}}: the conversation starts without “{{profile}}”",
        { machine: context.machineName, profile: claudeProfile },
      ),
    );
  }
  const model = provider?.models.find((item) => item.id === modelId);
  if (fastMode && model?.supports_fast_mode !== true) {
    toast.info(
      translateUi(
        "mesh.start.fastModeUnsupported",
        "Fast mode isn't available for this model on {{machine}}: the conversation starts without it",
        { machine: context.machineName },
      ),
    );
  }
  return {
    claudeProfile: profile,
    fastMode:
      fastMode && model?.supports_fast_mode === true
        ? {
            supportsConfigInheritance: Boolean(
              provider?.profile_capability?.supports_config_inheritance,
            ),
          }
        : null,
  };
}
