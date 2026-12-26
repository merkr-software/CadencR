import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";

import {
  getPluginTabActivityQueryKey,
  usePluginTabActivity,
  usePluginTabStopBackend,
  type PluginTabSummary,
} from "@/api/generated";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiErrorMessage, toastError } from "@/lib/api-errors";
import {
  setPluginTabActivityOpen,
  usePluginTabRuntimeStore,
} from "@/lib/plugin-tabs/runtime-store";

import { PluginTabAccessBadge } from "./PluginTabAccess";
import { ActivitySection, BackendPanel, CommandList } from "./PluginTabActivitySections";
import { PluginTabIcon } from "./PluginTabIcon";
import { accessLevelCopy, backendBinaries } from "./plugin-tab-access";

/** Refetch while open: commands and the backend move on their own. */
const REFRESH_MS = 2000;

/**
 * What a custom tab ran in this conversation: the commands Cadencr ran for
 * it and its native backend, with the backend's log and a Stop control.
 * Opened from the "+" menu's **Activity…**; one per tab instance. A page
 * (`featureId` null) opens it from its title bar, with what it keeps
 * `running` above the rest. The dialog
 * hides native views while open, so the guest can't cover it. Memoized: it
 * stays mounted in every kept-alive tab, hidden ones included.
 */
export const PluginTabActivityDialog = memo(function PluginTabActivityDialog({
  instanceId,
  featureId,
  summary,
  running,
}: {
  instanceId: string;
  featureId: number | null;
  summary: PluginTabSummary;
  running?: ReactNode;
}): ReactNode {
  const { t } = useUiTranslation();
  const open = usePluginTabRuntimeStore((state) => state.activityOpen === instanceId);
  if (!open) return null;
  const isPage = featureId === null;
  return (
    <Dialog open onOpenChange={(next) => !next && setPluginTabActivityOpen(null)}>
      <DialogContent className="gap-0 p-0 sm:max-w-xl">
        <DialogHeader className="border-b border-border px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-foreground">
              <PluginTabIcon svg={summary.icon_svg} />
            </span>
            <DialogTitle className="text-base font-semibold">
              {t("customTabs.activity.title", "{{name}} activity", { name: summary.name })}
            </DialogTitle>
            <PluginTabAccessBadge
              level={summary.access_level}
              isPage={isPage}
              permissions={summary.permissions}
            />
          </div>
          <DialogDescription className="text-xs">
            {
              accessLevelCopy(summary.access_level, t, { isPage, permissions: summary.permissions })
                .summary
            }{" "}
            {isPage
              ? t("customPages.activity.scope", "Shown since Cadencr started.")
              : t(
                  "customTabs.activity.conversationScope",
                  "Shown for this conversation since Cadencr started.",
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[calc(var(--app-vh)*0.6)] space-y-5 overflow-y-auto px-6 py-4">
          {running}
          <ActivityRecords featureId={featureId} summary={summary} />
        </div>
      </DialogContent>
    </Dialog>
  );
});

/** What the service recorded for the plugin: its own reads, so a failure here
 *  leaves what the page keeps running, and its Stop, on screen. */
function ActivityRecords({
  featureId,
  summary,
}: {
  featureId: number | null;
  summary: PluginTabSummary;
}): ReactElement {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const params = featureId === null ? undefined : { feature_id: featureId };
  const activity = usePluginTabActivity(summary.id, params, {
    query: { refetchInterval: REFRESH_MS },
  });
  const stop = usePluginTabStopBackend({
    mutation: {
      onSuccess: () =>
        queryClient.invalidateQueries({
          queryKey: getPluginTabActivityQueryKey(summary.id, params),
        }),
      onError: (error) =>
        toastError(
          error,
          translateUi("customTabs.activity.stopError", "The backend could not be stopped"),
        ),
    },
  });
  if (activity.isPending) {
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
        {t("customTabs.pluginTabActivityDialog.loadingActivity", "Loading activity…")}
      </p>
    );
  }
  if (activity.isError) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {apiErrorMessage(
          activity.error,
          t("customTabs.activity.loadError", "The tab's activity could not be loaded"),
        )}
      </p>
    );
  }
  return (
    <>
      {summary.commands.length > 0 ? (
        <ActivitySection title={t("customTabs.pluginTabActivityDialog.commands", "Commands")}>
          <CommandList records={activity.data.commands} isPage={featureId === null} />
        </ActivitySection>
      ) : null}
      {summary.backend && featureId !== null ? (
        <ActivitySection
          title={t("customTabs.pluginTabActivityDialog.nativeBackend", "Native backend")}
        >
          <p className="break-all font-mono text-[11.5px] text-muted-foreground">
            {backendBinaries(summary.backend)}
          </p>
          <BackendPanel
            status={activity.data.backend}
            stopping={stop.isPending}
            onStop={() => stop.mutate({ id: summary.id, featureId })}
          />
        </ActivitySection>
      ) : null}
    </>
  );
}
