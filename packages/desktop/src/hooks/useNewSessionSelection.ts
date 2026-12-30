/**
 * The agent and model a *new* conversation would start on — the workspace's
 * last-used pair, the same in every project (or the provider default).
 *
 * The schedule editor uses it so its model chip shows the concrete model a run
 * will use instead of the words "project default": a schedule is read months
 * after it is written, and "whatever the project says" is not something you can
 * check at a glance.
 *
 * The precedence cascade lives in the backend (`GET /agent/selection`); this
 * hook only reads the resolved pair.
 */
import { useEffect, useMemo } from "react";
import { DEFAULT_PROVIDER } from "@/shared/models";
import { useAgentCatalog } from "@/api/agentRuntime";
import { useResolvedSelection, sessionSelectionOf } from "@/api/agentSelection";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";

const STALE_MS = 5 * 60 * 1000;

export interface NewSessionSelection {
  providerId: string | undefined;
  modelId: string | undefined;
  /** `true` until the backend has answered. Until then the selection is a
   *  fallback, not the real new-session pair — a chip that presented it as
   *  final would be showing the user the wrong model. */
  isLoading: boolean;
}

export function useNewSessionSelection(enabled: boolean, profile?: string): NewSessionSelection {
  const catalog = useAgentCatalog({ staleTime: STALE_MS });
  const selectionQuery = useResolvedSelection({ enabled, profile });

  const resolved = sessionSelectionOf(selectionQuery.data);
  const profileError = enabled && profile != null ? selectionQuery.error : null;
  useEffect(() => {
    if (profileError) {
      toastError(
        profileError,
        translateUi(
          "conversation.runtime.selectionError",
          "Failed to resolve the runtime selection",
        ),
      );
    }
  }, [profileError]);
  const fallbackProviderId = catalog.data?.default_provider ?? DEFAULT_PROVIDER;
  const providerId = profileError ? undefined : (resolved?.provider_id ?? fallbackProviderId);
  const modelId = profileError
    ? undefined
    : (resolved?.model_id ??
      catalog.data?.providers.find((provider) => provider.id === fallbackProviderId)
        ?.default_model ??
      "");

  const isLoading =
    catalog.isLoading || (enabled && (selectionQuery.isLoading || selectionQuery.isPending));

  return useMemo(() => ({ providerId, modelId, isLoading }), [providerId, modelId, isLoading]);
}
