import { useCallback, useEffect, type ReactElement } from "react";
import {
  CircleOffIcon,
  MonitorIcon,
  PuzzleIcon,
  RotateCwIcon,
  SettingsIcon,
  TerminalIcon,
} from "lucide-react";

import { EmptyState } from "@/components/EmptyState";
import { PluginTabIcon } from "@/components/plugin-tabs/PluginTabIcon";
import { PluginTabOverlay } from "@/components/plugin-tabs/PluginTabOverlay";
import {
  guestOverlayState,
  staticOverlayState,
} from "@/components/plugin-tabs/plugin-tab-static-state";
import { usePluginTabNavigation } from "@/components/plugin-tabs/usePluginTabNavigation";
import { useOpenCustomTabProject } from "@/components/settings/custom-tabs/useOpenCustomTabProject";
import { SidebarCollapsedChrome } from "@/components/SidebarCollapsedChrome";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { Button } from "@/components/ui/button";
import { pageProcessCountLabel, useLivePageProcessCount } from "@/hooks/usePluginPageProcesses";
import { usePluginPages, type PluginPageSummary } from "@/hooks/usePluginPages";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  openPluginPage,
  setPluginPagePlaceholder,
  setPluginPageSettingsOpen,
  usePluginPageStore,
} from "@/lib/plugin-pages/page-store";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import { pluginPageInstanceId } from "@/lib/plugin-tabs/instance-id";
import { refreshPluginTabsOrToast } from "@/lib/plugin-tabs/live-instances";
import { setPluginTabActivityOpen } from "@/lib/plugin-tabs/runtime-store";

import { LiveDot } from "./PluginPageProcesses";

/**
 * The route of a custom page: a title bar and the place its native view is laid
 * over. The page itself runs in `PluginPagesHost`.
 */
export function PluginPageView({ pluginId }: { pluginId: string }): ReactElement {
  const { t } = useUiTranslation();
  const pages = usePluginPages();
  const summary = pages.data?.find((page) => page.id === pluginId);
  if (summary) return <PageFrame summary={summary} />;
  const desktop = pluginTabsAvailable();
  return (
    <div data-feature-chrome="standard" className="flex h-full flex-col bg-background">
      <PageHeader title={t("customPages.view.title", "Page")} />
      <div className="min-h-0 flex-1">
        {!desktop ? (
          <EmptyState
            icon={<MonitorIcon className="size-5" aria-hidden />}
            title={t("customPages.view.desktopOnly", "Desktop only")}
            description={t(
              "customPages.view.desktopDescription",
              "Pages from plugins open in the Cadencr desktop app.",
            )}
          />
        ) : pages.isPending ? (
          <PluginTabOverlay state={LOADING} name={pluginId} {...NO_ACTIONS} />
        ) : (
          <EmptyState
            icon={<PuzzleIcon className="size-5" aria-hidden />}
            title={t("customPages.view.missingTitle", "This page isn't installed")}
            description={
              pages.error
                ? apiErrorMessage(
                    pages.error,
                    t("customPages.view.loadError", "The installed pages could not be read."),
                  )
                : t(
                    "customPages.view.missingDescription",
                    "It was removed, or never installed here. Find it in the Marketplace.",
                  )
            }
          />
        )}
      </div>
    </div>
  );
}

const LOADING = { kind: "loading" } as const;
const noop = (): void => undefined;
const NO_ACTIONS = { onReload: noop, onManage: noop, onOpenProject: noop };

function PageFrame({ summary }: { summary: PluginPageSummary }): ReactElement {
  const { t } = useUiTranslation();
  const { id, name } = summary;
  const surface = usePluginPageStore((state) => state.surfaces[id]);
  const navigation = usePluginTabNavigation();
  const opener = useOpenCustomTabProject();
  const blocked = staticOverlayState(summary, true);
  const runs = blocked === null;
  useEffect(() => {
    if (runs) openPluginPage(id);
  }, [id, runs]);
  const placeholder = useCallback(
    (element: HTMLDivElement | null) => setPluginPagePlaceholder(id, element),
    [id],
  );
  const overlay = blocked ?? (surface ? guestOverlayState(surface.phase) : LOADING);
  return (
    <div data-feature-chrome="standard" className="flex h-full flex-col bg-background">
      <PageHeader
        title={summary.page.label}
        icon={<PluginTabIcon svg={summary.icon_svg} className="text-primary" />}
        onSettings={
          runs && summary.configuration.length > 0 ? () => setPluginPageSettingsOpen(id) : undefined
        }
        activity={
          runs && summary.commands.length > 0 ? <PageActivityButton summary={summary} /> : null
        }
        // An installed page refreshes itself; its author reloads a build.
        onReload={summary.managed ? undefined : surface?.reload}
      />
      <div
        ref={placeholder}
        data-plugin-page={id}
        data-plugin-page-state={overlay?.kind ?? "ready"}
        className="relative min-h-0 flex-1 overflow-hidden"
      >
        {overlay?.kind === "disabled" ? (
          <EmptyState
            icon={<CircleOffIcon className="size-5" aria-hidden />}
            title={t("customPages.view.offTitle", "{{name}} is off", { name })}
            description={t(
              "customPages.view.offDescription",
              "Review what this page asks for and turn it on in Settings.",
            )}
            action={
              <Button size="sm" variant="outline" onClick={navigation.openSettings}>
                {t("customPages.view.manage", "Manage pages")}
              </Button>
            }
          />
        ) : overlay ? (
          <PluginTabOverlay
            state={overlay}
            name={name}
            onReload={surface?.reload ?? refreshPluginTabsOrToast}
            onManage={navigation.openSettings}
            onOpenProject={() => opener.open(id)}
            openingProject={opener.openingId === id}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Opens what the page ran and keeps running; counts the latter. */
function PageActivityButton({ summary }: { summary: PluginPageSummary }): ReactElement {
  const { t } = useUiTranslation();
  const count = useLivePageProcessCount(summary);
  const label =
    count > 0
      ? pageProcessCountLabel(count, t)
      : t("customPages.view.activity", "What this page runs");
  return (
    <Button
      variant="ghost"
      size={count > 0 ? "xs" : "icon-xs"}
      title={label}
      aria-label={label}
      onClick={() => setPluginTabActivityOpen(pluginPageInstanceId(summary.id))}
    >
      <TerminalIcon aria-hidden />
      {count > 0 ? (
        <>
          <LiveDot />
          <span className="font-mono text-[11px] tabular-nums">{count}</span>
        </>
      ) : null}
    </Button>
  );
}

function PageHeader({
  title,
  icon,
  activity,
  onSettings,
  onReload,
}: {
  title: string;
  icon?: ReactElement;
  activity?: ReactElement | null;
  onSettings?: () => void;
  onReload?: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { collapsed, setCollapsed } = useSidebarCollapsed();
  const settings = t("customPages.view.settings", "Page settings");
  const reload = t("customPages.view.reload", "Reload page");
  return (
    <header className="titlebar-drag flex h-12 shrink-0 items-center gap-2.5 border-b border-border/60 px-5">
      <SidebarCollapsedChrome visible={collapsed} onExpand={() => setCollapsed(false)} />
      {icon}
      <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h1>
      {activity}
      {onReload && (
        <Button
          variant="ghost"
          size="icon-xs"
          title={reload}
          aria-label={reload}
          onClick={onReload}
        >
          <RotateCwIcon aria-hidden />
        </Button>
      )}
      {onSettings && (
        <Button
          variant="ghost"
          size="icon-xs"
          title={settings}
          aria-label={settings}
          onClick={onSettings}
        >
          <SettingsIcon aria-hidden />
        </Button>
      )}
    </header>
  );
}
