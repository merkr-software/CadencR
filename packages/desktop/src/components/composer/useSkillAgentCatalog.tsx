import { useMemo, type ReactElement } from "react";
import { Loader2Icon } from "lucide-react";
import { useAgentCatalog, type RuntimeProviderOption } from "@/api/agentRuntime";
import type { Provider } from "@/components/agent-session/ModelMetaChip";
import { pickerProviderFromCatalog } from "@/components/runtimeModelPickerGroups";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isValidFlagToken } from "@/lib/virtual-skill-catalog";
import { availableCatalogProviders } from "@/shared/models";

interface SkillAgentCatalog {
  providers: RuntimeProviderOption[];
  /** What the model picker offers: only ids a skill flag can carry. */
  pickerProviders: Provider[];
  /** What to show instead of the controls while there is no catalog. */
  placeholder: ReactElement | null;
}

/**
 * The agents a skill's sessions can run on, as the wizard's pickers show them:
 * this machine's, or those of `machine`.
 */
export function useSkillAgentCatalog(machine?: string): SkillAgentCatalog {
  const { t } = useUiTranslation();
  const catalog = useAgentCatalog({ machine });
  const providers = useMemo(
    () => availableCatalogProviders(catalog.data?.providers),
    [catalog.data?.providers],
  );
  const pickerProviders = useMemo(
    (): Provider[] =>
      providers
        .filter((provider) => isValidFlagToken(provider.id))
        .map((provider) => {
          const picked = pickerProviderFromCatalog(provider);
          return {
            ...picked,
            models: picked.models.filter((model) => isValidFlagToken(model.id)),
          };
        })
        .filter((provider) => provider.models.length > 0),
    [providers],
  );
  const placeholder =
    catalog.isError && !catalog.data ? (
      <p data-composer-group className="px-1 text-[11px] text-destructive" role="alert">
        {apiErrorMessage(
          catalog.error,
          t(
            "conversation.composer.virtualSkillAgentControls.loadAgentsFailed",
            "Could not load the installed agents.",
          ),
        )}
      </p>
    ) : catalog.isLoading ? (
      <span data-composer-group className="flex items-center" role="status">
        <span className="composer-instrument gap-1.5 text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
          {t("conversation.composer.virtualSkillAgentControls.loadingAgents", "Loading agents…")}
        </span>
      </span>
    ) : null;
  return { providers, pickerProviders, placeholder };
}
