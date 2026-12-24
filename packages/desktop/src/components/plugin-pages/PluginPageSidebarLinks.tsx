import { memo, type ReactElement } from "react";
import { Link, useRouterState } from "@tanstack/react-router";

import { PluginTabIcon } from "@/components/plugin-tabs/PluginTabIcon";
import { pageProcessCountLabel, useLivePageProcessCount } from "@/hooks/usePluginPageProcesses";
import { useOpenablePluginPages, type PluginPageSummary } from "@/hooks/usePluginPages";
import { useUiTranslation } from "@/lib/i18n/ui";
import { pluginPageInstanceId } from "@/lib/plugin-tabs/instance-id";
import { usePluginTabRuntimeStore } from "@/lib/plugin-tabs/runtime-store";
import { cn } from "@/lib/utils";

import { LiveDot } from "./PluginPageProcesses";

/** The sidebar entries of the installed pages, below Cadencr's own. */
export const PluginPageSidebarLinks = memo(function PluginPageSidebarLinks(): ReactElement {
  const pages = useOpenablePluginPages();
  return (
    <>
      {pages.map((page) => (
        <PluginPageSidebarLink key={page.id} page={page} />
      ))}
    </>
  );
});

const PluginPageSidebarLink = memo(function PluginPageSidebarLink({
  page,
}: {
  page: PluginPageSummary;
}): ReactElement {
  const { t } = useUiTranslation();
  // A boolean, so navigating between other pages doesn't re-render the link.
  const active = useRouterState({
    select: (state) => state.location.pathname === `/pages/${page.id}`,
  });
  const badge = usePluginTabRuntimeStore((state) => state.badges[pluginPageInstanceId(page.id)]);
  const running = useLivePageProcessCount(page);
  return (
    <Link
      to="/pages/$pluginId"
      params={{ pluginId: page.id }}
      data-nav-item
      data-nav-type="page"
      data-nav-id={page.id}
      title={page.description ?? undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none transition-colors",
        "focus-visible:bg-accent focus-visible:outline-none",
        active
          ? "bg-accent/50 text-accent-foreground font-medium"
          : "text-foreground hover:bg-accent/50",
      )}
    >
      <PluginTabIcon svg={page.icon_svg} className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">{page.page.label}</span>
      {running > 0 ? (
        <span
          role="img"
          aria-label={pageProcessCountLabel(running, t)}
          title={pageProcessCountLabel(running, t)}
          className="ml-auto inline-flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-muted-foreground tabular-nums"
        >
          <LiveDot />
          {running}
        </span>
      ) : null}
      {badge ? (
        <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
          {badge}
        </span>
      ) : null}
    </Link>
  );
});
