import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchAgentCatalog, type AgentCatalog } from "@/api/agentRuntime";
import { agentCatalogKey } from "@/lib/workspace-provider";
import { CommandItem } from "@/components/ui/command";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { MODEL_INSET_CLASS, PICKER_ITEM_CLASS } from "./RuntimeModelPickerChrome";
import type { ModelEntry } from "./runtimeModelPickerGroups";

/** Only this explicit action may request account discovery. Reopening the
 * picker, switching workspaces and query retries must stay passive. */
export function LoadProviderModels({ entry, cwd }: { entry: ModelEntry; cwd?: string }) {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const load = useMutation({
    mutationFn: async () => {
      const { providers } = await fetchAgentCatalog({
        load_models: entry.providerId,
        ...(cwd ? { cwd } : {}),
      });
      const loaded = providers.find((provider) => provider.id === entry.providerId);
      if (
        !loaded ||
        loaded.status !== "available" ||
        loaded.models.some((model) => model.discovery)
      ) {
        throw new Error(
          loaded?.status_message ??
            t("conversation.composer.runtimeModelPicker.loadFailed", "Could not load models"),
        );
      }
      return loaded;
    },
    retry: false,
    onSuccess: (loaded) => {
      // Only replace this installed provider. Other entries may depend on the profile.
      client.setQueriesData<AgentCatalog>(
        { queryKey: agentCatalogKey(cwd).slice(0, 2) },
        (catalog) =>
          catalog && {
            ...catalog,
            providers: catalog.providers.map((provider) =>
              provider.id === loaded.id ? loaded : provider,
            ),
          },
      );
    },
    onError: (error) =>
      toastError(
        error,
        t("conversation.composer.runtimeModelPicker.loadFailed", "Could not load models"),
      ),
  });
  return (
    <CommandItem
      value={entry.value}
      keywords={entry.keywords}
      disabled={load.isPending}
      onSelect={() => load.mutate()}
      className={cn(MODEL_INSET_CLASS, PICKER_ITEM_CLASS, "py-1.5 text-xs")}
    >
      {load.isPending
        ? t("conversation.composer.runtimeModelPicker.loading", "Loading models…")
        : t("conversation.composer.runtimeModelPicker.load", "Load models…")}
    </CommandItem>
  );
}
