import { useUiTranslation } from "@/lib/i18n/ui";
import {
  createContext,
  memo,
  useContext,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Columns2Icon, Loader2Icon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";

export interface ViewedProgressProps {
  viewedCount: number;
  fileCount: number;
  isPending: boolean;
}

/** How many of the diff's files are marked viewed, and whether a mark is being saved. */
export function ViewedProgress({
  viewedCount,
  fileCount,
  isPending,
}: ViewedProgressProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="truncate text-xs text-muted-foreground tabular-nums" aria-live="polite">
      {t(
        "workspace.git.gitDiffToolbar.viewedFiles",
        "{{viewed, number}}/{{total, number}} viewed",
        { viewed: viewedCount, total: fileCount },
      )}
      {isPending ? t("workspace.git.gitDiffToolbar.updating", " · Updating…") : ""}
    </span>
  );
}

interface GitDiffToolbarProps {
  diffMode: "unified" | "split";
  onDiffModeChange: (mode: "unified" | "split") => void;
  isPreferenceLoading: boolean;
  /** Passed while the file list, whose header shows it, is not on screen. */
  progress?: ViewedProgressProps;
}

/** The diff's controls, in the row above it (`DiffToolbarSlotContent`). */
export const GitDiffToolbar = memo(function GitDiffToolbar({
  diffMode,
  onDiffModeChange,
  isPreferenceLoading,
  progress,
}: GitDiffToolbarProps): ReactElement {
  const { t } = useUiTranslation();
  const split = diffMode === "split";
  const current = split
    ? t("workspace.git.gitDiffToolbar.split", "Split")
    : t("workspace.git.gitDiffToolbar.unified", "Unified");
  const label = isPreferenceLoading
    ? t("workspace.git.gitDiffToolbar.loadingDisplay", "Loading display…")
    : `${t("workspace.git.gitDiffToolbar.diffDisplay", "Diff display")} · ${current}`;
  return (
    <div
      role="toolbar"
      aria-label={t("workspace.git.gitDiffToolbar.diffDisplay", "Diff display")}
      className="flex shrink-0 items-center gap-2"
    >
      {/* The views come first: a row too short for both leaves the count to
          the files' own marks. */}
      {progress && (
        <span className="flex min-w-0 @max-[38rem]:hidden">
          <ViewedProgress {...progress} />
        </span>
      )}
      <ShortcutTooltip label={label} alignRight>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("workspace.git.gitDiffToolbar.split", "Split")}
          aria-pressed={split}
          aria-busy={isPreferenceLoading}
          disabled={isPreferenceLoading}
          onClick={() => onDiffModeChange(split ? "unified" : "split")}
          className={TOOL_BUTTON_CLASS}
        >
          {isPreferenceLoading ? (
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Columns2Icon className="size-3.5" aria-hidden />
          )}
        </Button>
      </ShortcutTooltip>
    </div>
  );
});

/** `undefined` outside a provider; `null` until the slot is on screen. */
const DiffToolbarSlotContext = createContext<HTMLElement | null | undefined>(undefined);

/**
 * Lets the row above a diff hold the diff's own controls. The diff knows its
 * settings and its progress, and the row knows where there is room for them:
 * the Git tab's toolbar, or the title line of a commit.
 */
export function DiffToolbarSlotProvider({
  children,
}: {
  children: (slot: ReactElement) => ReactNode;
}): ReactElement {
  const [element, setElement] = useState<HTMLElement | null>(null);
  return (
    <DiffToolbarSlotContext value={element}>
      {children(<div ref={setElement} className="flex shrink-0 items-center gap-2 empty:hidden" />)}
    </DiffToolbarSlotContext>
  );
}

/** Renders into the slot of the row above; in place where no row offers one. */
export function DiffToolbarSlotContent({ children }: { children: ReactNode }): ReactNode {
  const slot = useContext(DiffToolbarSlotContext);
  if (slot === undefined) return <div className="flex justify-end px-1.5 py-1">{children}</div>;
  return slot ? createPortal(children, slot) : null;
}
