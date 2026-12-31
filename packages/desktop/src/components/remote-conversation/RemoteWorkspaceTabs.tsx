import { memo, type ComponentType, type ReactElement } from "react";
import {
  CodeIcon,
  FileTextIcon,
  GitCompareArrowsIcon,
  GlobeIcon,
  HouseIcon,
  LayoutTemplateIcon,
  PanelRightDashedIcon,
  TerminalIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import {
  moveFocusWithArrows,
  PHONE_BAR_TABS,
  PHONE_TAB_CLASS,
  phoneTabLabel,
} from "@/components/feature-layout/phone-tab-bar";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useTabRail } from "@/hooks/useTabRail";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import type { RemoteUnavailableShortcut } from "@/lib/mesh/remote-unavailable-actions";
import { notifyRemoteOnly, remoteOnlyReason } from "@/lib/mesh/remote-workspace";
import { cn } from "@/lib/utils";
import type { BuiltinTabKind } from "@/stores/feature-layout-schema";
import {
  REMOTE_UNAVAILABLE_CLASS,
  RemoteEntryTooltip,
  RemoteUnavailableButton,
  remoteEntryLabel,
  type RemoteEntry,
} from "./RemoteUnavailableControl";

type GreyedTab = { value: BuiltinTabKind; Icon: ComponentType<{ className?: string }> } & (
  | { action: RemoteUnavailableShortcut }
  | { action: null; label: () => string }
);

/** The side tabs of a local conversation's root pane, in its default order. */
const GREYED_TABS: readonly GreyedTab[] = [
  { value: "home", action: "pane-home", Icon: HouseIcon },
  { value: "terminal", action: "pane-terminal", Icon: TerminalIcon },
  { value: "git", action: "pane-git", Icon: GitCompareArrowsIcon },
  { value: "editor", action: "pane-editor", Icon: CodeIcon },
  { value: "browser", action: "pane-browser", Icon: GlobeIcon },
  {
    value: "preview",
    action: null,
    label: () => translateUi("conversation.webSocketSessionFeatureBlockTabs.previewTab", "Preview"),
    Icon: FileTextIcon,
  },
];

const AGENT_TAB = "agent";

const AUTO_LAYOUT: RemoteEntry = { action: "layout-auto-toggle" };

function tabEntry(tab: GreyedTab): RemoteEntry {
  return tab.action ? { action: tab.action } : { action: null, id: tab.value, label: tab.label() };
}

function notifyTab(value: string, machineName: string | null): void {
  const tab = GREYED_TABS.find((candidate) => candidate.value === value);
  if (tab) notifyRemoteOnly(remoteEntryLabel(tabEntry(tab)), machineName);
}

function agentTabLabel(): string {
  return translateUi("conversation.webSocketSessionAgentTab.agentTab", "Agent");
}

function AgentTabTrigger(): ReactElement {
  const label = agentTabLabel();
  const keys = useShortcutKeys("pane-agent");
  return (
    <ShortcutTooltip label={label} keys={keys}>
      {/* No tab panel here: the session below is the agent's, outside the tabs. */}
      <TabsTrigger value={AGENT_TAB} data-feature-tab-kind={AGENT_TAB} aria-controls={undefined}>
        <AgentIcon className="size-4 shrink-0" />
        <span data-tab-label>{label}</span>
      </TabsTrigger>
    </ShortcutTooltip>
  );
}

function GreyedTabTrigger({
  tab,
  machineName,
}: {
  tab: GreyedTab;
  machineName: string | null;
}): ReactElement {
  const entry = tabEntry(tab);
  return (
    <RemoteEntryTooltip entry={entry} machineName={machineName}>
      <TabsTrigger
        value={tab.value}
        aria-disabled="true"
        aria-description={remoteOnlyReason(machineName)}
        aria-controls={undefined}
        data-feature-tab-kind={tab.value}
        data-remote-unavailable={tab.value}
        className={REMOTE_UNAVAILABLE_CLASS}
      >
        <tab.Icon className="size-4 shrink-0" />
        <span data-tab-label>{remoteEntryLabel(entry)}</span>
      </TabsTrigger>
    </RemoteEntryTooltip>
  );
}

/**
 * The root pane's strip of a local conversation, on another machine's: the
 * Agent tab on screen, Home, Terminal, Git, Editor, Browser and Preview greyed out
 * (they act on the machine that runs the conversation, so none is mounted
 * here), and the layout controls greyed beside them. A press on a greyed tab
 * says why.
 */
export const RemoteWorkspaceTabStrip = memo(function RemoteWorkspaceTabStrip({
  machineName,
}: {
  machineName: string | null;
}): ReactElement {
  const { t } = useUiTranslation();
  const layouts: RemoteEntry = {
    action: null,
    id: "layouts",
    label: t("workspace.tools.layoutMenu.layouts", "Layouts"),
  };
  return (
    <div
      data-pane-tab-strip
      data-remote-tab-strip
      className="flex shrink-0 items-stretch border-b border-border"
    >
      <Tabs
        value={AGENT_TAB}
        // Mouse down or Enter on a greyed tab: it stays on the agent and says why.
        onValueChange={(value) => notifyTab(value, machineName)}
        activationMode="manual"
        className="flex min-w-0 flex-1"
      >
        <TabsList className="flex-1 overflow-x-auto overflow-y-hidden border-b-0">
          <AgentTabTrigger />
          {GREYED_TABS.map((tab) => (
            <GreyedTabTrigger key={tab.value} tab={tab} machineName={machineName} />
          ))}
        </TabsList>
      </Tabs>
      <div data-pane-strip-tools className="ml-auto flex shrink-0 items-center gap-0.5 pr-2">
        <RemoteUnavailableButton
          entry={AUTO_LAYOUT}
          machineName={machineName}
          icon={PanelRightDashedIcon}
          inStrip
          alignRight
        />
        {/* Saved layouts arrange this machine's panes. */}
        <RemoteUnavailableButton
          entry={layouts}
          machineName={machineName}
          icon={LayoutTemplateIcon}
          inStrip
          alignRight
        />
      </div>
    </div>
  );
});

/** The tabs with a slot of their own in the phone bar, after Agent. */
const PHONE_GREYED_TABS = GREYED_TABS.filter((tab) => PHONE_BAR_TABS.includes(tab.value));

/**
 * The phone layout's tab bar (or rail, where `PhoneTabBar` makes one) on
 * another machine's conversation: Agent selected, the others greyed. A tap on
 * one says where it runs (a finger opens no tooltip).
 */
export const RemotePhoneTabBar = memo(function RemotePhoneTabBar({
  machineName,
}: {
  machineName: string | null;
}): ReactElement {
  const { t } = useUiTranslation();
  const rail = useTabRail();
  const orientation = rail ? "vertical" : "horizontal";
  const reason = remoteOnlyReason(machineName);
  return (
    <div
      role="tablist"
      aria-label={t("phone.tabs.barLabel", "Conversation tabs")}
      aria-orientation={orientation}
      data-phone-tab-bar
      data-rail={rail ?? undefined}
      data-remote-tab-strip
      className="phone-tab-bar"
      onKeyDown={(event) => moveFocusWithArrows(event, orientation)}
    >
      <button type="button" role="tab" aria-selected tabIndex={0} className={PHONE_TAB_CLASS}>
        <AgentIcon className="size-5 shrink-0" />
        <span data-phone-tab-label className="max-w-full truncate text-[11px] font-medium">
          {agentTabLabel()}
        </span>
      </button>
      {PHONE_GREYED_TABS.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={false}
          aria-disabled="true"
          aria-description={reason}
          tabIndex={-1}
          data-feature-tab-kind={tab.value}
          data-remote-unavailable={tab.value}
          className={cn(PHONE_TAB_CLASS, "opacity-50")}
          onClick={() => notifyTab(tab.value, machineName)}
        >
          <tab.Icon className="size-5 shrink-0" />
          <span data-phone-tab-label className="max-w-full truncate text-[11px] font-medium">
            {phoneTabLabel(tab.value, { label: remoteEntryLabel(tabEntry(tab)) }, t)}
          </span>
        </button>
      ))}
    </div>
  );
});
