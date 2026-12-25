import { useId, type ReactNode } from "react";
import type { PluginMemberKind, PluginTabSummary } from "@/api/generated";
import { isPage } from "@/hooks/usePluginPages";
import { useUiTranslation } from "@/lib/i18n/ui";
import { tabGlance } from "./custom-tab-model";
import type { TabControls } from "./CustomTabCard";
import { CustomTabDetails } from "./CustomTabDetails";
import { TabBadges, TabNotices, TabWhere } from "./CustomTabGlance";
import { StatusBadge } from "./CustomTabStatusBadge";
import type { PartStatus } from "./plugin-part-state";
import { pluginPartLabel } from "./plugin-parts";
import { DisclosureHeader, type Disclosure } from "./PluginCard";

export function PluginPartList({ children }: { children: ReactNode }): React.JSX.Element {
  return <ul className="divide-y divide-border/50">{children}</ul>;
}

function PartName({
  kind,
  id,
  badges,
  notes,
}: {
  kind: PluginMemberKind;
  id: string;
  badges: ReactNode;
  notes?: ReactNode;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs font-medium">{pluginPartLabel(kind, t)}</span>
        <span className="truncate font-mono text-[10.5px] text-muted-foreground">{id}</span>
        {badges}
      </span>
      {notes}
    </span>
  );
}

/** A tab or a page of a plugin: it opens on what it may do, where it is on and its settings. */
export function TabPartRow({
  tab,
  controls,
  disclosure,
}: {
  tab: PluginTabSummary;
  controls: TabControls;
  disclosure: Disclosure;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const detailsId = useId();
  const overrides = controls.overridesFor(tab.id);
  const glance = tabGlance(tab, controls, t);
  return (
    <li>
      <DisclosureHeader
        disclosure={disclosure}
        controls={detailsId}
        trailing={<TabWhere glance={glance} />}
        className="px-4 py-2.5"
      >
        <PartName
          kind={isPage(tab) ? "page" : "tab"}
          id={tab.id}
          badges={<TabBadges tab={tab} glance={glance} />}
          notes={<TabNotices tab={tab} glance={glance} expanded={disclosure.expanded} />}
        />
      </DisclosureHeader>
      {disclosure.expanded ? (
        <div id={detailsId} className="border-t border-border/50 bg-muted/20">
          <CustomTabDetails
            tab={tab}
            overrides={overrides}
            controls={controls}
            paused={glance.paused}
            alone={false}
          />
        </div>
      ) : null}
    </li>
  );
}

/** A part with nothing to open here: its state, and what to do about it. */
export function PlainPartRow({
  kind,
  id,
  status,
  action,
}: {
  kind: PluginMemberKind;
  id: string;
  status: PartStatus;
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <PartName
        kind={kind}
        id={id}
        badges={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
        notes={
          status.hint ? (
            <span className="mt-0.5 block break-words text-xs text-muted-foreground">
              {status.hint}
            </span>
          ) : null
        }
      />
      {action ? <span className="shrink-0">{action}</span> : null}
    </li>
  );
}
