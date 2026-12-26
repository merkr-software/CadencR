import { memo, useEffect, useMemo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";

import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { lazyChunk } from "@/components/lazy/lazy-chunk";
import { usePluginIdentity } from "@/components/plugin-surfaces/usePluginIdentity";
import { usePluginSurface } from "@/components/plugin-surfaces/usePluginSurface";
import { PluginTabActivityDialog } from "@/components/plugin-tabs/PluginTabActivityDialog";
import { PluginConfirmationDialog } from "@/components/plugin-tabs/PluginConfirmationDialog";
import { staticOverlayState } from "@/components/plugin-tabs/plugin-tab-static-state";
import { useActiveTabShortcuts } from "@/components/plugin-tabs/useTabShortcuts";
import { useDocumentVisible } from "@/hooks/useDocumentVisible";
import { keepsCommandsRunning } from "@/hooks/usePluginPageProcesses";
import { usePluginPages, type PluginPageSummary } from "@/hooks/usePluginPages";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  closePluginPage,
  setPluginPageSettingsOpen,
  setPluginPageSurface,
  usePluginPageStore,
} from "@/lib/plugin-pages/page-store";
import { openConversation, prepareConversation } from "@/lib/plugin-pages/prepare-conversation";
import { pluginPageInstanceId } from "@/lib/plugin-tabs/instance-id";
import { clearInstanceState } from "@/lib/plugin-tabs/runtime-store";

import { PluginPageProcesses } from "./PluginPageProcesses";

// Its form is large, and most sessions never open it.
const PluginPageSettingsDialog = lazyChunk(() =>
  import("./PluginPageSettingsDialog").then((module) => module.PluginPageSettingsDialog),
);

/**
 * Every running custom page (docs/CUSTOM_TABS.md §11.1). A page starts the
 * first time it is opened, then outlives its route, so it keeps its scroll and
 * its state while the user works elsewhere. It stops with the app, or once it
 * is turned off, blocked or uninstalled.
 */
export const PluginPagesHost = memo(function PluginPagesHost(): ReactElement | null {
  const opened = usePluginPageStore((state) => state.opened);
  return opened.length === 0 ? null : <RunningPages opened={opened} />;
});

function RunningPages({ opened }: { opened: readonly string[] }): ReactElement {
  const { data: pages } = usePluginPages();
  const running = useMemo(
    () =>
      opened.flatMap((id) => {
        const summary = pages?.find((page) => page.id === id);
        return summary && staticOverlayState(summary, true) === null ? [summary] : [];
      }),
    [opened, pages],
  );
  useEffect(() => {
    if (!pages) return;
    for (const id of opened) {
      if (running.some((page) => page.id === id)) continue;
      clearInstanceState(pluginPageInstanceId(id));
      closePluginPage(id);
    }
  }, [opened, pages, running]);
  return (
    <>
      {running.map((summary) => (
        <RunningPage key={summary.id} summary={summary} />
      ))}
    </>
  );
}

const RunningPage = memo(function RunningPage({
  summary,
}: {
  summary: PluginPageSummary;
}): ReactElement {
  const { id } = summary;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const instanceId = pluginPageInstanceId(id);
  const placeholder = usePluginPageStore((state) => state.placeholders[id] ?? null);
  const settingsOpen = usePluginPageStore((state) => state.settingsOpen === id);
  const { t } = useUiTranslation();
  const documentVisible = useDocumentVisible();
  const shortcuts = useActiveTabShortcuts(summary.shortcuts);
  const plugin = usePluginIdentity(summary, shortcuts);
  const surface = useMemo(() => ({ kind: "page" as const, instanceId }), [instanceId]);
  const page = useMemo(
    () => ({
      prepareConversation: prepareConversation.bind(null, { navigate, queryClient }),
      openConversation: openConversation.bind(null, navigate),
      openSettings: () => setPluginPageSettingsOpen(id),
    }),
    [id, navigate, queryClient],
  );
  const guest = usePluginSurface({
    instanceId,
    featureId: null,
    context: null,
    plugin,
    live: true,
    visible: placeholder !== null && documentVisible,
    placeholder,
    shortcuts,
    surface,
    page,
  });
  useEffect(() => setPluginPageSurface(id, guest), [guest, id]);
  useEffect(() => () => setPluginPageSurface(id, null), [id]);
  const running = useMemo(
    () => (keepsCommandsRunning(summary) ? <PluginPageProcesses summary={summary} /> : null),
    [summary],
  );
  return (
    <>
      <PluginConfirmationDialog instanceId={instanceId} />
      <PluginTabActivityDialog
        instanceId={instanceId}
        featureId={null}
        summary={summary}
        running={running}
      />
      {settingsOpen && (
        <LazyBoundary
          label={t("customPages.view.settings", "Page settings")}
          variant="overlay"
          onDismiss={() => setPluginPageSettingsOpen(null)}
        >
          <PluginPageSettingsDialog summary={summary} />
        </LazyBoundary>
      )}
    </>
  );
});
