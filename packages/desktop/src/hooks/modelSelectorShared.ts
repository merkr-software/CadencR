import { DEFERRED_DEFAULT } from "@/lib/provider-model-aliases";
import type { UiTranslator } from "@/lib/i18n/ui";
import type { AgentCatalog, RuntimeModelOption } from "@/api/agentRuntime";
import type { AgentTypeSetting } from "@/shared/models";
import type { ModelSelectorRowProvider } from "@/components/ModelSelectorRow";

export type ModelSelectorLevel = "global" | "feature";

export const INHERIT_VALUE = "__inherit__";

export const WORKSPACE_ONLY_AGENT_TYPES: readonly AgentTypeSetting[] = ["auto_name"] as const;

export function modelSelectorAgentLabel(type: AgentTypeSetting, t: UiTranslator): string {
  switch (type) {
    case "session":
      return t("settings.agents.modelSelector.session", "Session");
    case "auto_name":
      return t("settings.agents.modelSelector.namesAndRequests", "Names, PRs and MRs");
  }
}

export interface ModelSelectorRowState {
  agentType: AgentTypeSetting;
  stateLabel: string;
  selectedProviderId: string;
  selectedProviderLabel: string;
  selectedModelId: string;
  selectedModelLabel: string;
  selectedModelDescription?: string;
  providers: ModelSelectorRowProvider[];
  isInherited: boolean;
  onInherit?: () => void;
  onSelect: (providerId: string, modelId: string) => void;
}

export interface UseModelSelectorStateParams {
  level: ModelSelectorLevel;
  featureId?: number;
  /** Rows to show; defaults to every agent type the level supports. */
  agentTypes?: readonly AgentTypeSetting[];
}

export interface UseModelSelectorStateResult {
  isLoading: boolean;
  hasCatalogError: boolean;
  hasSelectionError: boolean;
  rows: ModelSelectorRowState[];
}

export function getProviderLabel(
  providers: ModelSelectorRowProvider[],
  providerId: string,
): string {
  return providers.find((provider) => provider.id === providerId)?.label ?? providerId;
}

function getModelOption(
  providers: AgentCatalog["providers"] | undefined,
  providerId: string,
  modelId: string,
): RuntimeModelOption | undefined {
  const provider = providers?.find((candidate) => candidate.id === providerId);
  const selected = modelId === DEFERRED_DEFAULT ? provider?.default_model : modelId;
  return provider?.models.find((model) => model.id === selected);
}

export function getModelLabel(
  providers: AgentCatalog["providers"] | undefined,
  providerId: string,
  modelId: string,
): string {
  return getModelOption(providers, providerId, modelId)?.label ?? modelId;
}

export function getModelDescription(
  providers: AgentCatalog["providers"] | undefined,
  providerId: string,
  modelId: string,
): string | undefined {
  return getModelOption(providers, providerId, modelId)?.description;
}
