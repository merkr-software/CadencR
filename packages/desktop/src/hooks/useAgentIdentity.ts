import { useUiTranslation } from "@/lib/i18n/ui";
import { useProviderMetadata } from "@/lib/provider-icons";
import { parseThinkingEffort, thinkingEffortLabel } from "@/shared/thinking-effort";

export interface AgentIdentityInput {
  providerId?: string | null;
  modelId?: string | null;
  thinkingEffort?: string | null;
}

export interface AgentIdentity {
  meta: NonNullable<ReturnType<typeof useProviderMetadata>>;
  /** Model and effort, in words. */
  setup: string;
  /** Provider, model and effort, in words. */
  detail: string;
}

/** The agent a conversation runs; null while it has no provider. */
export function useAgentIdentity(input: AgentIdentityInput): AgentIdentity | null {
  const { t } = useUiTranslation();
  const meta = useProviderMetadata(input.providerId, null, "mono");
  if (!meta) return null;
  const effort = parseThinkingEffort(input.thinkingEffort ?? undefined);
  const setup = [
    input.modelId?.trim() || t("sidebar.provider.defaultModel", "Default"),
    effort ? thinkingEffortLabel(effort) : t("sidebar.provider.defaultEffort", "Default"),
  ].join(" · ");
  return { meta, setup, detail: `${meta.label} · ${setup}` };
}
