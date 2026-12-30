import { browserTabLabel } from "./browser-tab-label";
import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, useState, type ReactElement } from "react";
import {
  ChevronDownIcon,
  EyeOffIcon,
  GlobeIcon,
  Loader2Icon,
  PinIcon,
  PlusIcon,
} from "lucide-react";

import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PROFILE_ID, type CookieMode } from "@/lib/browser-settings";
import type { BrowserTabMetadata } from "@/lib/desktop-bridge";
import { DocTab } from "@/components/view-tabs/DocTab";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";
import { ViewTabList } from "@/components/view-tabs/ViewTabList";
import { VIEW_ROW_CLASS } from "@/components/view-tabs/view-tab-classes";
import { cn } from "@/lib/utils";
import { BrowserTabContextMenu, isAgentSharedTab } from "./BrowserTabContextMenu";
import { browserTabDragProps, type BrowserTabDragState } from "./browser-tab-drag";
import { BrowserTabOverflow } from "./BrowserTabOverflow";
import { BrowserPageIcon, BrowserTemporaryTabIcon } from "./BrowserTabIcons";
import { browserTabActionLabel } from "./useBrowserTabOrganization";
import type { BrowserWorkspaceModel } from "./useBrowserWorkspaceModel";

const MAX_VISIBLE_TABS = 20;

interface BrowserTabStripProps {
  model: BrowserWorkspaceModel;
  onChromeOverlayOpenChange?: (open: boolean) => void;
}

export function BrowserTabStrip({
  model,
  onChromeOverlayOpenChange,
}: BrowserTabStripProps): ReactElement {
  const { t } = useUiTranslation();
  const busy = model.pendingAction !== null;
  const pinnedCount = model.state.tabs.findIndex((tab) => !tab.pinned);
  const pinnedEnd = pinnedCount < 0 ? model.state.tabs.length : pinnedCount;
  const unpinnedCount = model.state.tabs.length - pinnedEnd;
  const visibleTabs = boundedVisibleTabs(model.state.tabs, model.state.activeTabId);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const draggedTab = model.state.tabs.find((tab) => tab.id === draggedTabId);
  const finishDrag = useCallback((): void => {
    setDraggedTabId(null);
    setDropTargetId(null);
  }, []);
  const leaveDropTarget = useCallback((tabId: string): void => {
    setDropTargetId((current) => (current === tabId ? null : current));
  }, []);
  return (
    <div className={cn("gap-1", VIEW_ROW_CLASS)}>
      <ViewTabList
        label={t("workspace.tools.browserTabOverflow.browserTabs", "Browser tabs")}
        activeKey={model.state.activeTabId}
        count={model.state.tabs.length}
      >
        {visibleTabs.map(({ tab, index }) => (
          <BrowserTabPill
            key={tab.id}
            tab={tab}
            index={index}
            groupStart={tab.pinned ? 0 : pinnedEnd}
            groupEnd={tab.pinned ? pinnedEnd - 1 : model.state.tabs.length - 1}
            closableOthers={unpinnedCount > (tab.pinned ? 0 : 1)}
            busy={busy}
            onActivate={model.activateTab}
            onClose={model.closeTab}
            onSetPinned={model.setTabPinned}
            onDuplicate={model.duplicateTab}
            onReorder={model.reorderTab}
            onCloseOthers={model.closeOtherTabs}
            onRevokeAgentAccess={model.revokeAgentAccess}
            onMenuOpenChange={onChromeOverlayOpenChange}
            dragging={draggedTabId === tab.id}
            dropTarget={dropTargetId === tab.id && draggedTabId !== tab.id}
            acceptsDrop={Boolean(draggedTabId && draggedTab?.pinned === tab.pinned)}
            onDragStart={setDraggedTabId}
            onDragOver={setDropTargetId}
            onDragLeave={leaveDropTarget}
            onDragEnd={finishDrag}
          />
        ))}
      </ViewTabList>
      <NewBrowserTabButton
        defaultMode={model.defaultMode}
        creatingMode={model.creatingMode}
        onNewTab={model.newTab}
        onOpenChange={onChromeOverlayOpenChange}
      />
      <span className="flex-1" />
      {busy ? (
        <span
          role="status"
          className="shrink-0 self-center"
          aria-label={
            model.pendingAction ? browserTabActionLabel(model.pendingAction, t) : undefined
          }
        >
          <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
        </span>
      ) : null}
      <BrowserTabOverflow
        tabs={model.state.tabs}
        activeTabId={model.state.activeTabId}
        onActivate={model.activateTab}
        onClose={model.closeTab}
        onReopen={model.reopenLastClosedTab}
        busy={busy}
        onOpenChange={onChromeOverlayOpenChange}
      />
    </div>
  );
}

interface BrowserTabPillProps extends BrowserTabDragState {
  tab: BrowserTabMetadata;
  index: number;
  groupStart: number;
  groupEnd: number;
  closableOthers: boolean;
  busy: boolean;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onSetPinned: (tabId: string, pinned: boolean) => void;
  onDuplicate: (tabId: string) => void;
  onReorder: (tabId: string, targetIndex: number) => void;
  onCloseOthers: (tabId: string) => void;
  onRevokeAgentAccess: (tab: BrowserTabMetadata) => void;
  onMenuOpenChange?: (open: boolean) => void;
}

const BrowserTabPill = memo(function BrowserTabPill({
  tab,
  index,
  groupStart,
  groupEnd,
  closableOthers,
  busy,
  onActivate,
  onClose,
  onSetPinned,
  onDuplicate,
  onReorder,
  onCloseOthers,
  onRevokeAgentAccess,
  onMenuOpenChange,
  ...drag
}: BrowserTabPillProps): ReactElement {
  const { t } = useUiTranslation();
  const label = browserTabLabel(tab, t);
  return (
    <ContextMenu onOpenChange={onMenuOpenChange}>
      <ContextMenuTrigger asChild>
        <DocTab
          {...browserTabDragProps(tab.id, busy, drag, (draggedId) => onReorder(draggedId, index))}
          className="rounded-[6px] data-dragging:opacity-40 data-drop-target:bg-foreground/[0.09]"
          label={label}
          title={
            tab.suspended
              ? t("workspace.tools.browserTabStrip.suspended", "{{label}} — opens when selected", {
                  label,
                })
              : tab.title
                ? label
                : tab.url
          }
          icon={<BrowserTabIndicators tab={tab} />}
          active={tab.isActive}
          closeLabel={t("workspace.tools.browserTabStrip.closeNamedTab", "Close {{label}}", {
            label,
          })}
          closeDisabled={busy}
          onSelect={() => onActivate(tab.id)}
          onClose={() => onClose(tab.id)}
        />
      </ContextMenuTrigger>
      <BrowserTabContextMenu
        tab={tab}
        index={index}
        groupStart={groupStart}
        groupEnd={groupEnd}
        closableOthers={closableOthers}
        busy={busy}
        onSetPinned={onSetPinned}
        onDuplicate={onDuplicate}
        onReorder={onReorder}
        onCloseOthers={onCloseOthers}
        onClose={onClose}
        onRevokeAgentAccess={onRevokeAgentAccess}
      />
    </ContextMenu>
  );
});

const NewBrowserTabButton = memo(function NewBrowserTabButton({
  defaultMode,
  creatingMode,
  onNewTab,
  onOpenChange,
}: {
  defaultMode: CookieMode;
  creatingMode: CookieMode | null;
  onNewTab: (mode?: CookieMode) => Promise<void>;
  onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const creating = creatingMode !== null;
  const defaultLabel =
    defaultMode === "private"
      ? t("workspace.tools.browserTabStrip.private", "Private")
      : t("workspace.tools.browserTabStrip.normal", "Normal");
  const primaryLabel = creating
    ? creatingMode === "private"
      ? t("workspace.tools.browserTabStrip.openingPrivate", "Opening private browser tab")
      : t("workspace.tools.browserTabStrip.openingNormal", "Opening browser tab")
    : t("workspace.tools.browserTabStrip.newTabDefault", "New browser tab (default: {{mode}})", {
        mode: defaultLabel,
      });
  return (
    <div className="flex shrink-0 items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(TOOL_BUTTON_CLASS, "rounded-r-none")}
        disabled={creating}
        aria-busy={creating}
        aria-label={primaryLabel}
        title={primaryLabel}
        onClick={() => void onNewTab()}
      >
        {creating ? (
          <Loader2Icon className="size-3.5 animate-spin" />
        ) : (
          <PlusIcon className="size-3.5" />
        )}
      </Button>
      <DropdownMenu onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(TOOL_BUTTON_CLASS, "w-4 rounded-l-none")}
            disabled={creating}
            aria-label={t(
              "workspace.tools.browserTabStrip.chooseBrowserTabType",
              "Choose browser tab type",
            )}
            title={t(
              "workspace.tools.browserTabStrip.chooseBrowserTabType",
              "Choose browser tab type",
            )}
          >
            <ChevronDownIcon className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <DropdownMenuItem onSelect={() => void onNewTab("normal")}>
            <GlobeIcon />
            {t("workspace.tools.browserTabStrip.newTabNormal", "New tab (normal)")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void onNewTab("private")}>
            <EyeOffIcon />
            {t("workspace.tools.browserTabStrip.newPrivateTab", "New private tab")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
});

function boundedVisibleTabs(
  tabs: BrowserTabMetadata[],
  activeTabId: string | null,
): Array<{ tab: BrowserTabMetadata; index: number }> {
  const indexed = tabs.map((tab, index) => ({ tab, index }));
  if (indexed.length <= MAX_VISIBLE_TABS) return indexed;
  const visible = indexed.slice(0, MAX_VISIBLE_TABS);
  const active = indexed.find(({ tab }) => tab.id === activeTabId);
  if (active && active.index >= MAX_VISIBLE_TABS) visible[MAX_VISIBLE_TABS - 1] = active;
  return visible;
}

function BrowserTabIndicators({ tab }: { tab: BrowserTabMetadata }): ReactElement {
  const { t } = useUiTranslation();
  const isPrivate = tab.sessionProfileId === PROFILE_ID.private;
  const isAgentShared = isAgentSharedTab(tab);
  return (
    // Over the tab's click area, for their own tooltips.
    <span className="relative flex shrink-0 items-center gap-1">
      {tab.pinned ? (
        <PinIcon
          aria-label={t("workspace.tools.browserTabStrip.pinnedTab", "Pinned tab")}
          className="size-3"
        />
      ) : null}
      <BrowserPageIcon tab={tab} />
      {isAgentShared ? (
        <span
          role="img"
          aria-label={t("workspace.tools.browserTabStrip.sharedWithAgent", "Shared with agent")}
          title={t("workspace.tools.browserTabStrip.sharedWithAgent", "Shared with agent")}
        >
          <AgentIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
        </span>
      ) : null}
      {isPrivate ? (
        <span
          role="img"
          aria-label={t("workspace.tools.browserTabStrip.privateTab", "Private tab")}
          title={t("workspace.tools.browserTabStrip.privateTab", "Private tab")}
        >
          <EyeOffIcon aria-hidden="true" className="size-3 shrink-0 opacity-70" />
        </span>
      ) : null}
      {tab.temporary ? <BrowserTemporaryTabIcon /> : null}
    </span>
  );
}
