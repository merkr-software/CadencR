/**
 * What a scheduled run will actually be configured with.
 *
 * Every chip in the schedule editor answers the same two questions — what does
 * this run inherit, and what has the user pinned — so they resolve it once here
 * rather than each re-deriving the provider from the target.
 *
 * Inheritance differs by target kind. A schedule that creates the conversation
 * inherits the new-session selection (the same cascade "New session" walks); one
 * that posts into an existing conversation inherits that conversation's own
 * settings, which the features list already carries.
 */
import { useMemo } from "react";
import { useGetFeature, type Feature, type ScheduleTarget, type TargetKind } from "@/api/generated";
import {
  useAgentCatalog,
  type RuntimeModelOption,
  type RuntimeProviderOption,
} from "@/api/agentRuntime";
import type { Provider } from "@/components/agent-session/ModelMetaChip";
import { pickerProviderFromCatalog } from "@/components/runtimeModelPickerGroups";
import { useNewSessionSelection } from "@/hooks/useNewSessionSelection";
import { useProjectSidebarWorkspace, useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { resolveProviderModelAlias } from "@/lib/provider-model-aliases";
import { defaultEditModeFor } from "@/lib/provider-modes";
import { runsOnAnotherMachine } from "@/lib/schedules/machine";
import type { SidebarWorkspace } from "@/lib/sidebar-workspaces";
import { AUTO_NODE } from "../schedule-machine";
import { availableCatalogProviders } from "@/shared/models";
import { parseThinkingEffort, type ThinkingEffortLevel } from "@/shared/thinking-effort";
import type { PermissionMode } from "@/types/permission-mode";
import { parseAccessMode, type AccessMode } from "@/types/access-mode";

export interface ScheduleRuntime {
  /** Agent the run will use — pinned, inherited from the conversation, or the
   *  project default. */
  providerId: string | undefined;
  /** Catalog entry for that agent: its modes, access modes and models. */
  provider: RuntimeProviderOption | undefined;
  modelId: string | undefined;
  /** Catalog entry for the effective model — thinking-effort levels live here. */
  model: RuntimeModelOption | undefined;
  /** Agents the model picker may offer. An existing conversation is bound to
   *  its own, so only that one is listed. */
  pickerProviders: Provider[];
  permissionMode: PermissionMode;
  thinkingLevel: ThinkingEffortLevel | undefined;
  accessMode: AccessMode;
  profile: string | undefined;
  /** `true` while any layer this resolves from is still in flight. Everything
   *  below is a placeholder until it clears — the chip row shows a skeleton
   *  rather than presenting a fallback as the run's real configuration. */
  isResolving: boolean;
}

export function useScheduleRuntime(target: ScheduleTarget, projectPath?: string): ScheduleRuntime {
  // Only a target that creates the conversation inherits the new-session
  // selection; a `conversation` target would fetch a pair `inheritedRuntime`
  // then discards.
  const elsewhere = runsOnAnotherMachine(target);
  const auto = target.node?.trim() === AUTO_NODE;
  const fixedPeer = elsewhere && !auto;
  const inheritsNewSession = target.kind !== "conversation" && !fixedPeer;
  const pinnedProvider = target.provider?.trim() || undefined;
  const pinnedModel = target.model?.trim() || undefined;
  const pinnedProfile = target.profile?.trim() || undefined;
  // Match the scheduler: a legacy profile-only pin uses the configured
  // selection for that profile, bypassing the last-prompt selection.
  const profileOnly = !pinnedProvider && !pinnedModel ? pinnedProfile : undefined;
  const newSession = useNewSessionSelection(inheritsNewSession, profileOnly);
  const conversation = useTargetedConversation(target);
  const { defaultModel, defaultProfile } = useProjectSidebarWorkspace(target.project_id);
  const { isLoading: workspacesLoading } = useSidebarWorkspaces();
  // Auto needs the planning machine's workspace to choose the provider.
  const hasProjectWorkspace =
    target.kind === "new_conversation" && target.project_id != null && !fixedPeer;
  // A profile-only pin retains its global provider and model across project moves.
  const inheritsWorkspaceModel =
    hasProjectWorkspace && pinnedProvider == null && pinnedModel == null && pinnedProfile == null;
  const workspaceModel = inheritsWorkspaceModel ? defaultModel : undefined;
  const workspaceProfile =
    hasProjectWorkspace && (!auto || inheritsWorkspaceModel) ? defaultProfile : undefined;
  const catalogProfile = hasProjectWorkspace
    ? scheduleCatalogProfile(
        pinnedProfile,
        pinnedProvider ?? newSession.providerId,
        workspaceProfile,
        workspaceModel?.providerId,
      )
    : undefined;
  const { catalogProviders, catalogLoading } = useScheduleCatalog(
    auto ? undefined : projectPath,
    catalogProfile?.providerId,
    catalogProfile?.profileId,
  );

  return useMemo(() => {
    const preferredProvider = catalogProviders.find(
      (entry) => entry.id === workspaceModel?.providerId,
    );
    const preferredModel = findModel(
      preferredProvider,
      workspaceModel?.providerId,
      workspaceModel?.modelId,
    );
    const inherited = inheritedRuntime(
      target.kind,
      conversation.feature,
      preferredModel
        ? { providerId: workspaceModel?.providerId, modelId: preferredModel.id }
        : newSession,
    );
    const providerId = pinnedProvider ?? (fixedPeer ? undefined : inherited.providerId);
    const provider = catalogProviders.find((entry) => entry.id === providerId);
    // Auto can run here or on a peer, with different model and profile defaults.
    const modelId =
      pinnedModel ??
      (elsewhere ? undefined : unpinnedModelId(target, inherited, provider, providerId));
    return {
      providerId,
      provider,
      modelId,
      model: findModel(provider, providerId, modelId),
      pickerProviders: pickerProviders(catalogProviders, target.kind, providerId),
      permissionMode:
        (target.permission_mode as PermissionMode | undefined) ??
        (inherited.permissionMode as PermissionMode | undefined) ??
        defaultEditModeFor(providerId, provider?.modes),
      thinkingLevel: parseThinkingEffort(target.thinking_level ?? inherited.thinkingLevel),
      accessMode: parseAccessMode(target.access_mode ?? inherited.accessMode ?? undefined),
      profile:
        pinnedProfile ??
        inherited.profile ??
        (!elsewhere && workspaceProfile?.providerId === providerId
          ? workspaceProfile?.profileId
          : undefined),
      isResolving:
        catalogLoading ||
        conversation.isLoading ||
        // A new conversation starts on the new-session selection, so those queries
        // gate it; an existing one doesn't consult them at all.
        (inheritsNewSession && newSession.isLoading) ||
        (hasProjectWorkspace && workspacesLoading),
    };
  }, [
    catalogLoading,
    catalogProviders,
    conversation,
    elsewhere,
    fixedPeer,
    hasProjectWorkspace,
    inheritsNewSession,
    newSession,
    pinnedModel,
    pinnedProfile,
    pinnedProvider,
    target,
    workspaceModel,
    workspaceProfile,
    workspacesLoading,
  ]);
}

/** A pin scopes the catalog for its provider; an inherited profile must match a candidate provider. */
function scheduleCatalogProfile(
  pinnedProfile: string | undefined,
  inheritedProvider: string | undefined,
  workspaceProfile: SidebarWorkspace["defaultProfile"],
  workspaceModelProvider: string | undefined,
) {
  if (pinnedProfile != null) return { providerId: inheritedProvider, profileId: pinnedProfile };
  const profileProvider = workspaceProfile?.providerId;
  if (profileProvider === inheritedProvider || profileProvider === workspaceModelProvider) {
    return workspaceProfile;
  }
  return undefined;
}

function useScheduleCatalog(
  cwd: string | undefined,
  provider: string | undefined,
  profile: string | undefined,
) {
  const { data: catalog } = useAgentCatalog();
  const enabled = provider != null && profile != null;
  const scoped = useAgentCatalog({ cwd, provider, profile, enabled });
  const scopedProviders = enabled ? scoped.data?.providers : undefined;
  const providers = scopedProviders?.some(({ id }) => id === provider)
    ? scopedProviders
    : catalog?.providers;
  const catalogProviders = useMemo(() => availableCatalogProviders(providers), [providers]);
  return {
    catalogProviders,
    catalogLoading: catalog === undefined || (enabled && scoped.isLoading),
  };
}

interface InheritedRuntime {
  providerId: string | undefined;
  modelId: string | undefined;
  thinkingLevel: string | undefined;
  permissionMode: string | undefined;
  accessMode: string | undefined;
  profile: string | undefined;
}

function inheritedRuntime(
  kind: TargetKind,
  conversation: Feature | undefined,
  newSession: { providerId: string | undefined; modelId: string | undefined },
): InheritedRuntime {
  if (kind !== "conversation") {
    // A conversation that doesn't exist yet has no settings of its own; it will
    // start on the new-session selection, so that is what the chips show.
    return {
      providerId: newSession.providerId,
      modelId: newSession.modelId,
      thinkingLevel: undefined,
      permissionMode: undefined,
      accessMode: undefined,
      profile: undefined,
    };
  }
  return {
    providerId: conversation?.runtime_provider ?? undefined,
    modelId: conversation?.model_session ?? undefined,
    thinkingLevel: conversation?.thinking_effort ?? undefined,
    permissionMode: conversation?.permission_mode ?? undefined,
    accessMode: conversation?.access_mode ?? undefined,
    profile: conversation?.profile ?? undefined,
  };
}

/**
 * The model a run that pins none starts on, as the service resolves it when the
 * run fires (`schedules/runtime.rs`). A conversation keeps its own. A new one
 * takes the new-session model when its agent's catalog lists it, and that
 * agent's default otherwise, which is also what a schedule that pins its agent
 * but no model runs on.
 */
function unpinnedModelId(
  target: ScheduleTarget,
  inherited: InheritedRuntime,
  provider: RuntimeProviderOption | undefined,
  providerId: string | undefined,
): string | undefined {
  if (target.kind === "conversation") return inherited.modelId;
  if (target.provider == null) {
    // Without a catalog entry to check, keep the pair the backend resolved.
    const listed = provider == null || findModel(provider, providerId, inherited.modelId) != null;
    if (listed) return inherited.modelId;
  }
  return provider?.default_model ?? undefined;
}

/**
 * Settings store coarse aliases ("opus"); the catalog advertises concrete ids
 * ("opus[1m]"). Resolve through the same map the picker highlights with, so the
 * chip names the model and knows its effort levels.
 */
function findModel(
  provider: RuntimeProviderOption | undefined,
  providerId: string | undefined,
  modelId: string | undefined,
): RuntimeModelOption | undefined {
  const models = provider?.models ?? [];
  if (!providerId || !modelId) return undefined;
  const resolved = resolveProviderModelAlias(providerId, modelId, models);
  return models.find((entry) => entry.id === modelId || entry.id === resolved);
}

function pickerProviders(
  catalogProviders: RuntimeProviderOption[],
  kind: TargetKind,
  providerId: string | undefined,
): Provider[] {
  return catalogProviders
    .filter((provider) => kind !== "conversation" || provider.id === providerId)
    .map(pickerProviderFromCatalog);
}

/**
 * The conversation a `conversation` target names.
 *
 * Fetched by id rather than found in the project's feature list: `project_id` is
 * only required for `new_conversation` targets, so a conversation target that
 * omits it (the composer's locked target, when the route didn't carry a project)
 * would otherwise resolve to nothing and silently inherit the project defaults
 * instead of the conversation's own agent, model, mode and profile.
 */
function useTargetedConversation(target: ScheduleTarget): {
  feature: Feature | undefined;
  isLoading: boolean;
} {
  const featureId = target.feature_id ?? undefined;
  const enabled = featureId != null && target.kind === "conversation";
  // Held briefly: clicking through the conversation picker mounts this once per
  // conversation, and orval's default of 0 would refetch each one on every
  // revisit. A schedule's inherited settings don't change mid-edit.
  const { data: feature, isLoading } = useGetFeature(featureId ?? 0, {
    query: { enabled, staleTime: 60_000 },
  });
  return useMemo(
    () => ({
      feature: enabled ? feature : undefined,
      isLoading: enabled && isLoading,
    }),
    [enabled, feature, isLoading],
  );
}
