import { GitBranch, Search } from "lucide-react";
import type { ReactElement } from "react";

import { KbdShortcut } from "@/components/KbdShortcut";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { SidePanelToggle } from "@/components/view-tabs/SidePanelToggle";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";

/** Shows or hides the file tree, first in the row of the open files. */
export function EditorTreeToggle({
  visible,
  onToggle,
}: {
  visible: boolean;
  onToggle: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("editor-toggle-sidebar");
  return (
    <SidePanelToggle
      open={visible}
      label={
        visible
          ? t("workspace.editor.sidebar.closeTree", "Collapse file tree sidebar")
          : t("workspace.editor.sidebar.showTree", "Show file tree sidebar")
      }
      tooltip={
        visible
          ? t("workspace.editor.sidebar.collapseSidebar", "Collapse sidebar")
          : t("workspace.editor.sidebar.showSidebar", "Show sidebar")
      }
      keys={keys}
      onToggle={onToggle}
    />
  );
}

/** Top of the file tree: the search, and the toggle where no row of files holds it. */
export function EditorTreeHeader({
  isWorktree,
  onToggle,
  onOpenFileSearch,
}: {
  isWorktree: boolean;
  onToggle?: () => void;
  onOpenFileSearch: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const fuzzyKeys = useShortcutKeys("editor-fuzzy");
  return (
    <div className="flex h-9 shrink-0 items-center gap-1.5 px-1.5">
      {isWorktree && (
        <ShortcutTooltip
          label={t("workspace.editor.sidebar.worktree", "On a worktree branch")}
          alignLeft
        >
          <GitBranch
            aria-label={t("workspace.editor.sidebar.worktree", "On a worktree branch")}
            className="ml-1 h-3.5 w-3.5 shrink-0 text-primary"
          />
        </ShortcutTooltip>
      )}
      <button
        type="button"
        onClick={onOpenFileSearch}
        className="group flex h-[26px] min-w-0 flex-1 items-center gap-1.5 rounded-[6px] border border-border/60 bg-background/40 px-2 text-left text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground"
      >
        <Search className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {t("workspace.editor.sidebar.searchFiles", "Search files…")}
        </span>
        <KbdShortcut keys={fuzzyKeys} size="sm" />
      </button>
      {onToggle && <EditorTreeToggle visible onToggle={onToggle} />}
    </div>
  );
}
