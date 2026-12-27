import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
/**
 * Pre-first-prompt branch/worktree selector. A segmented chip with two halves:
 *
 *   • Branch chip — picks the branch the behavior applies to. Defaults to the
 *                   project's current branch (`defaultBranch`). The chevron
 *                   opens a virtualized, searchable list. `BranchInfo` carries
 *                   `attached_worktree_path` so we can surface "in use by
 *                   feature #N" inline and steer the mode toward reuse.
 *
 *   • Mode chip   — the explicit behavior (`WorktreeModePicker`): On branch /
 *                   Reuse·New worktree / From branch / From branch with
 *                   worktree. See `lib/worktree-mode` for the full matrix.
 *
 * The chosen `WorktreeMode` + branch are owned by the parent. The route layer
 * resolves them into `worktree_mode` / `worktree_base_branch` /
 * `worktree_reuse_branch` settings (and an optional checkout) before the first
 * `prompt.send` envelope — see `resolveWorktreeChoice` in `lib/worktree-mode`.
 */
import { memo, useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, GitBranchIcon } from "lucide-react";

import { BranchList, BranchRow } from "./worktree-branch-list";
import { cn } from "@/lib/utils";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useListBranches, type BranchInfo } from "@/api/generated";
import {
  phoneBranchListHeight,
  useBranchList,
  type BranchListRowContext,
} from "@/components/branch-chip/BranchList";
import { BRANCH_PICKER_CLASS, BranchSearchField } from "@/components/branch-chip/BranchPickerParts";
import {
  branchWorktreeState,
  createsBranch,
  firstPromptBranchEffect,
  isWorktreeModeDisabled,
  type WorktreeMode,
} from "@/lib/worktree-mode";
import { useBranchPickerOpen } from "./useBranchPickerOpen";
import { WorktreeModePicker } from "./WorktreeModePicker";
import {
  WORKTREE_GROUP,
  WORKTREE_MANIFEST_GROUP,
  WORKTREE_MANIFEST_SEGMENT,
  WORKTREE_SEGMENT_ACTIVE,
  WORKTREE_SEGMENT_TOOLTIP,
} from "./meta-bar-chip-styles";
import { SlidingText } from "@/components/SlidingText";

const EMPTY_BRANCHES: BranchInfo[] = [];

const REUSE_FLASH_MS = 420;

/** One-shot pulse when a reusable worktree selection lands after mount. */
function useWorktreeReuseFlash(isReusable: boolean, selectedBranch: string | null): boolean {
  const [reuseFlash, setReuseFlash] = useState(false);
  const skipReuseFlash = useRef(true);
  const reuseFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (skipReuseFlash.current) {
      skipReuseFlash.current = false;
      return;
    }
    if (!isReusable || selectedBranch == null) {
      setReuseFlash(false);
      return;
    }
    setReuseFlash(true);
    if (reuseFlashTimer.current != null) clearTimeout(reuseFlashTimer.current);
    reuseFlashTimer.current = setTimeout(() => {
      setReuseFlash(false);
      reuseFlashTimer.current = null;
    }, REUSE_FLASH_MS);
    return () => {
      if (reuseFlashTimer.current != null) {
        clearTimeout(reuseFlashTimer.current);
        reuseFlashTimer.current = null;
      }
    };
  }, [isReusable, selectedBranch]);

  return reuseFlash;
}

interface WorktreeButtonGroupProps {
  projectId: number;
  /**
   * The project's currently checked-out branch — used as the picker's default
   * hint and as the implicit value when nothing is picked. `undefined` while
   * the lookup is in flight.
   */
  defaultBranch: string | undefined;
  /** The project's main working-tree path — a branch already checked out here
   *  can't be reused/worktree'd (git forbids the same branch in two trees). */
  projectPath: string | undefined;
  /** Explicit branch/worktree behavior. */
  mode: WorktreeMode;
  onModeChange: (mode: WorktreeMode) => void;
  /** Picked branch, or `null` when implicitly using `defaultBranch`. */
  selectedBranch: string | null;
  onSelectedBranchChange: (next: string | null) => void;
  /** Behaviors to offer. Defaults to all four; the schedule editor drops
   *  "From branch", which its runs can't perform. */
  modes?: readonly WorktreeMode[];
  /** Bind the line's shortcuts. See `WorktreeChipProps.enableShortcuts`. */
  enableShortcuts?: boolean;
  /** `manifest`: inline tokens for the composer's launch sentence. */
  variant?: "chip" | "manifest";
}

interface BranchPickerBodyProps {
  query: string;
  defaultBranch: string | undefined;
  selectedBranch: string | null;
  branchesQuery: ReturnType<typeof useListBranches>;
  branchList: ReturnType<typeof useBranchList>;
  onQueryChange: (query: string) => void;
  onSelectDefault: () => void;
}

interface BranchPickerProps extends BranchPickerBodyProps {
  variant: "chip" | "manifest";
  open: boolean;
  branchLabel: string;
  effectHint: string | null;
  /** The list's shortcut is bound here, so the tooltip may name it. */
  showShortcut: boolean;
  onOpenChange: (open: boolean) => void;
  contentProps: ReturnType<typeof useBranchPickerOpen>["contentProps"];
}

function BranchPicker({
  variant,
  open,
  branchLabel,
  effectHint,
  showShortcut,
  onOpenChange,
  contentProps,
  ...body
}: BranchPickerProps): ReactElement {
  const { t } = useUiTranslation();
  const branchKeys = useShortcutKeys("agent-launch-branch");
  const label = t(
    "conversation.stream.worktreePopover.baseBranch",
    "Base branch: {{branchLabel}}",
    { branchLabel },
  );
  return (
    <AdaptivePopover open={open} onOpenChange={onOpenChange}>
      <ShortcutTooltip
        label={label}
        content={
          effectHint && (
            <span className="inline-block max-w-xs align-middle">
              {label}
              <span className="block">{effectHint}</span>
            </span>
          )
        }
        keys={showShortcut ? branchKeys : undefined}
        disabled={open}
        above
        className={WORKTREE_SEGMENT_TOOLTIP}
      >
        <AdaptivePopoverTrigger asChild>
          <button
            type="button"
            className={
              variant === "manifest"
                ? WORKTREE_MANIFEST_SEGMENT
                : cn(WORKTREE_SEGMENT_ACTIVE, "rounded-l-md")
            }
            aria-label={variant === "manifest" ? label : undefined}
            aria-description={effectHint ?? undefined}
          >
            <GitBranchIcon className="size-3 shrink-0" />
            <SlidingText
              text={branchLabel}
              className={cn("max-w-[160px]", variant === "manifest" && "phone:max-w-none")}
            />
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          </button>
        </AdaptivePopoverTrigger>
      </ShortcutTooltip>
      <AdaptivePopoverContent
        className="w-[28rem] max-w-[calc(100vw-2rem)] p-0"
        align="start"
        sheetTitle={t("conversation.stream.worktreePopover.sheetTitle", "Choose a branch")}
        sheetTitleVisible
        {...contentProps}
      >
        <BranchPickerBody {...body} />
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
}

/** The search field, the project's default branch, then every branch. */
function BranchPickerBody({
  query,
  defaultBranch,
  selectedBranch,
  branchesQuery,
  branchList,
  onQueryChange,
  onSelectDefault,
}: BranchPickerBodyProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className={cn(BRANCH_PICKER_CLASS, "min-h-0 phone:overflow-y-auto")}>
      <BranchSearchField
        placeholder={t("conversation.stream.worktreePopover.searchBranches", "Search branches…")}
        value={query}
        onChange={onQueryChange}
        onKeyDown={branchList.onKeyDown}
      />
      <button
        type="button"
        onClick={onSelectDefault}
        className={cn(
          "flex w-full shrink-0 items-center gap-2 border-b px-3 py-2 text-left text-sm hover:bg-accent phone:min-h-11 phone:px-4",
          selectedBranch == null && "bg-accent/50",
        )}
      >
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium leading-tight phone:wrap-anywhere">
            {defaultBranch
              ? t(
                  "conversation.stream.worktreePopover.projectDefaultBranch",
                  "Project default ({{branch}})",
                  { branch: defaultBranch },
                )
              : t("conversation.stream.worktreePopover.projectDefault", "Project default")}
          </div>
          <div className="text-xs text-muted-foreground leading-tight">
            {t(
              "conversation.stream.worktreePopover.useTheBranchTheProjectIsCurrently",
              "Use the branch the project is currently on.",
            )}
          </div>
        </div>
        {selectedBranch == null && (
          <CheckIcon className="size-3.5 shrink-0 text-[var(--chip-worktree-fg)]" />
        )}
      </button>
      <BranchList
        isLoading={branchesQuery.isLoading}
        isError={branchesQuery.isError}
        error={branchesQuery.error}
        list={branchList.list}
      />
    </div>
  );
}

export const WorktreeButtonGroup = memo(function WorktreeButtonGroup({
  projectId,
  defaultBranch,
  projectPath,
  mode,
  onModeChange,
  selectedBranch,
  onSelectedBranchChange,
  modes,
  enableShortcuts = true,
  variant = "chip",
}: WorktreeButtonGroupProps): ReactElement {
  const { t } = useUiTranslation();
  const { open, setOpen, query, setQuery, contentProps } = useBranchPickerOpen(enableShortcuts);
  const branchesQuery = useListBranches(
    { project_id: projectId },
    { query: { enabled: open || selectedBranch != null } },
  );
  const branches = branchesQuery.data ?? EMPTY_BRANCHES;
  const state = branchWorktreeState({ selectedBranch, defaultBranch, branches, projectPath });
  const reuseFlash = useWorktreeReuseFlash(
    mode === "branch_worktree" && state.hasWorktree,
    selectedBranch,
  );

  const closePicker = useCallback(() => setOpen(false), [setOpen]);
  const { selectBranch, handlePick } = useBranchSelection({
    branches,
    defaultBranch,
    projectPath,
    mode,
    onModeChange,
    onSelectedBranchChange,
    close: closePicker,
  });
  const branchList = useBranchPickerList({
    branches,
    query,
    defaultBranch,
    selectedBranch,
    onPick: handlePick,
  });

  const branchLabel =
    state.effectiveBranch ?? t("conversation.stream.worktreePopover.branchFallback", "branch");
  const effectHint = firstPromptBranchEffect({ mode, selectedBranch, defaultBranch }, t);
  // The manifest reads "<mode> from <branch>"; the chip reads "<branch> | <mode>".
  const modePicker = (
    <WorktreeModePicker
      variant={variant}
      mode={mode}
      onModeChange={onModeChange}
      state={state}
      modes={modes}
      effectHint={effectHint}
      enableModeShortcut={enableShortcuts}
      projectId={projectId}
    />
  );

  return (
    <div
      className={cn(
        variant === "manifest" ? WORKTREE_MANIFEST_GROUP : WORKTREE_GROUP,
        reuseFlash && "worktree-reuse-flash",
        // On phone the manifest group has no box of its own: its tokens flash.
        reuseFlash && variant === "manifest" && "phone:[&_button]:worktree-reuse-flash",
      )}
    >
      {variant === "manifest" && modePicker}
      {variant === "manifest" && (
        <span className="px-0.5 text-muted-foreground">{manifestJoiner(mode, t)}</span>
      )}
      <BranchPicker
        variant={variant}
        open={open}
        query={query}
        branchLabel={branchLabel}
        effectHint={effectHint}
        showShortcut={enableShortcuts}
        defaultBranch={defaultBranch}
        selectedBranch={selectedBranch}
        branchesQuery={branchesQuery}
        branchList={branchList}
        onOpenChange={setOpen}
        contentProps={contentProps}
        onQueryChange={setQuery}
        onSelectDefault={() => selectBranch(null)}
      />

      {variant === "chip" && (
        <>
          <div className="w-px bg-border" aria-hidden="true" />
          {modePicker}
        </>
      )}
    </div>
  );
});

/** Picking a branch also moves the mode when the new branch requires it. */
function useBranchSelection({
  branches,
  defaultBranch,
  projectPath,
  mode,
  onModeChange,
  onSelectedBranchChange,
  close,
}: {
  branches: BranchInfo[];
  defaultBranch: string | undefined;
  projectPath: string | undefined;
  mode: WorktreeMode;
  onModeChange: (mode: WorktreeMode) => void;
  onSelectedBranchChange: (next: string | null) => void;
  close: () => void;
}) {
  const selectBranch = useCallback(
    (next: string | null) => {
      onSelectedBranchChange(next);
      const nextState = branchWorktreeState({
        selectedBranch: next,
        defaultBranch,
        branches,
        projectPath,
      });
      if (nextState.hasWorktree) {
        onModeChange("branch_worktree");
      } else if (isWorktreeModeDisabled(mode, nextState)) {
        onModeChange("on_branch");
      }
      close();
    },
    [branches, close, defaultBranch, mode, onModeChange, onSelectedBranchChange, projectPath],
  );

  const handlePick = useCallback(
    (branch: BranchInfo) => {
      selectBranch(branch.name === defaultBranch ? null : branch.name);
    },
    [defaultBranch, selectBranch],
  );

  return { selectBranch, handlePick };
}

function useBranchPickerList({
  branches,
  query,
  defaultBranch,
  selectedBranch,
  onPick,
}: {
  branches: BranchInfo[];
  query: string;
  defaultBranch: string | undefined;
  selectedBranch: string | null;
  onPick: (branch: BranchInfo) => void;
}) {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const renderBranchRow = useCallback(
    (ctx: BranchListRowContext) => (
      <BranchRow
        branch={ctx.branch}
        isActive={ctx.isActive}
        isDefault={defaultBranch === ctx.branch.name}
        isSelected={selectedBranch === ctx.branch.name}
        onPick={onPick}
      />
    ),
    [defaultBranch, onPick, selectedBranch],
  );
  return useBranchList({
    branches,
    query,
    onPick,
    renderRow: renderBranchRow,
    height: phone ? phoneBranchListHeight(branches.length) : 240,
    emptyState: (
      <p className="text-sm text-muted-foreground p-3 text-center">
        {t("conversation.stream.worktreePopover.noMatchingBranches", "No matching branches.")}
      </p>
    ),
  });
}

/** "<mode> from|on <branch>" — the word linking the two manifest tokens. */
function manifestJoiner(mode: WorktreeMode, t: UiTranslator): string {
  return createsBranch(mode)
    ? t("conversation.stream.worktreePopover.fromBranch", "from")
    : t("conversation.stream.worktreePopover.onBranch", "on");
}
