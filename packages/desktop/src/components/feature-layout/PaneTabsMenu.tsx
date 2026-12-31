import { useRef, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { KeyboardOnlyShortcutHint } from "@/components/KbdShortcut";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { ShortcutId } from "@/lib/shortcuts/registry";
import type { LayoutLeaf, TabKind } from "@/stores/feature-layout-schema";
import { FeatureTabIcon } from "./FeatureTabIcon";
import type { FeatureTabs } from "./types";

/**
 * The pane's tabs behind one button, for a strip that names its conversation
 * and is too narrow to also line them up. The embedder's styles show either
 * this or the tabs.
 */
export function PaneTabsMenu({
  leaf,
  tabs,
  onActivateTab,
}: {
  leaf: LayoutLeaf;
  tabs: FeatureTabs;
  onActivateTab: (tab: TabKind) => void;
}): ReactNode {
  const { t } = useUiTranslation();
  const pickedRef = useRef<TabKind | null>(null);
  const active = leaf.activeTabId ? tabs[leaf.activeTabId] : undefined;
  if (!active) return null;
  const label = t("workspace.tools.paneTabsMenu.label", "Tab: {{name}}", { name: active.label });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-pane-tabs-menu
          aria-label={label}
          title={label}
          className="flex h-6 shrink-0 items-center gap-0.5 self-center rounded-md px-1 text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
        >
          <FeatureTabIcon def={active} />
          <ChevronDownIcon className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={() => {
          // The menu keeps the focus until it is gone, then gives it back to its
          // button: a tab that takes the keyboard (the terminal, the editor) is
          // asked again right after that.
          const picked = pickedRef.current;
          pickedRef.current = null;
          if (picked) queueMicrotask(() => onActivateTab(picked));
        }}
      >
        {leaf.tabIds.map((tab) => {
          const def = tabs[tab];
          if (!def) return null;
          const isActive = tab === leaf.activeTabId;
          return (
            <DropdownMenuItem
              key={tab}
              role="menuitemradio"
              aria-checked={isActive}
              disabled={def.disabledReason !== undefined}
              title={def.disabledReason}
              onSelect={() => {
                pickedRef.current = tab;
                onActivateTab(tab);
              }}
            >
              <FeatureTabIcon def={def} />
              {def.label}
              {isActive && <CheckIcon className="size-3.5" />}
              {def.shortcutId && <TabKeys shortcutId={def.shortcutId} />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TabKeys({ shortcutId }: { shortcutId: ShortcutId }): ReactNode {
  return <KeyboardOnlyShortcutHint keys={useShortcutKeys(shortcutId)} className="ml-auto pl-4" />;
}
