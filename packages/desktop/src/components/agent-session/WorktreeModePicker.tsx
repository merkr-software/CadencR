import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
/**
 * Mode segment of the pre-first-prompt worktree chip. Opens a popover listing
 * the explicit branch/worktree behaviors (see `lib/worktree-mode`), each with
 * a one-line description and an adaptive disabled state. Replaces the old
 * boolean "Use worktree" toggle.
 */
import { memo, useCallback, useState, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, GitBranchIcon, LoaderCircle } from "lucide-react";

import { cn } from "@/lib/utils";
import { defaultWorktreeModeMutationKey } from "@/lib/default-worktree-mode";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { useMutationPending } from "@/hooks/query-activity";
import { useScopedShortcut } from "@/hooks/useShortcut";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { KBD_HINT_PROPS, ResolvedShortcutHint } from "@/components/KbdShortcut";
import { focusInSkillWizard } from "@/components/composer/skill-wizard-focus";
import {
  WORKTREE_MODES,
  describeWorktreeMode,
  isWorktreeModeDisabled,
  nextWorktreeMode,
  type BranchWorktreeState,
  type WorktreeMode,
} from "@/lib/worktree-mode";
import {
  WORKTREE_MANIFEST_SEGMENT,
  WORKTREE_MANIFEST_SEGMENT_ACTIVE,
  WORKTREE_SEGMENT,
  WORKTREE_SEGMENT_ACTIVE,
  WORKTREE_SEGMENT_TOOLTIP,
} from "./meta-bar-chip-styles";
import { SlidingText } from "@/components/SlidingText";
import { guideAnchor } from "@/lib/guides/guide-anchor";

/** Modes that actually provision a worktree light the segment cyan, matching
 *  the old "Use worktree" active state. `from_branch` (project path) stays
 *  neutral even though it creates a branch. */
function modeUsesWorktree(mode: WorktreeMode): boolean {
  return mode === "branch_worktree" || mode === "from_branch_worktree";
}

interface WorktreeModePickerProps {
  mode: WorktreeMode;
  onModeChange: (mode: WorktreeMode) => void;
  state: BranchWorktreeState;
  /** Behaviors to list. Defaults to all of them. */
  modes?: readonly WorktreeMode[];
  /** Future-tense summary of what the first prompt will do — surfaced as a
   *  footer so the deferred-until-send behavior is explicit. `null` hides it. */
  effectHint?: string | null;
  /** Bind the cycle shortcut. See `WorktreeChipProps.enableShortcuts`. */
  enableModeShortcut?: boolean;
  /** `manifest`: an inline token of the composer's launch sentence. */
  variant?: "chip" | "manifest";
  /** Project whose default mode a pick may save; the label changes once it is saved. */
  projectId: number;
}

export const WorktreeModePicker = memo(function WorktreeModePicker({
  mode,
  onModeChange,
  state,
  modes = WORKTREE_MODES,
  effectHint,
  enableModeShortcut = true,
  variant = "chip",
  projectId,
}: WorktreeModePickerProps): ReactElement {
  const { t } = useUiTranslation();
  const saving = useMutationPending({ mutationKey: defaultWorktreeModeMutationKey(projectId) });
  const [open, setOpen] = useState(false);
  const cycleKeys = useShortcutKeys("agent-worktree-mode");
  const active = modeUsesWorktree(mode);
  const label =
    variant === "manifest"
      ? manifestModeLabel(mode, state, t)
      : describeWorktreeMode(mode, state, t).label;
  const accessibleLabel = worktreePickerLabel(t, variant, label);
  const handlePick = useCallback(
    (next: WorktreeMode) => {
      onModeChange(next);
      setOpen(false);
    },
    [onModeChange],
  );

  // Cycles the behavior in place — no popover, matching the thinking-effort and
  // permission-mode chips. The trigger's `SlidingText` animates the new label,
  // so the change is still visible from the keyboard.
  useScopedShortcut(
    "agent-worktree-mode",
    () => {
      if (focusInSkillWizard()) return;
      const next = nextWorktreeMode(mode, state, modes);
      if (next) onModeChange(next);
    },
    "agent",
    { enabled: enableModeShortcut, preventDefault: true },
  );

  return (
    <AdaptivePopover open={open} onOpenChange={setOpen}>
      <ShortcutTooltip
        label={accessibleLabel}
        keys={enableModeShortcut ? cycleKeys : undefined}
        disabled={open}
        above
        className={WORKTREE_SEGMENT_TOOLTIP}
      >
        <AdaptivePopoverTrigger asChild>
          <button
            // The schedule editor shows the same sentence but binds no
            // shortcut: no guide hangs there.
            {...(variant === "manifest" && enableModeShortcut && guideAnchor("worktree.mode"))}
            type="button"
            className={
              variant === "manifest"
                ? active
                  ? WORKTREE_MANIFEST_SEGMENT_ACTIVE
                  : WORKTREE_MANIFEST_SEGMENT
                : cn(active ? WORKTREE_SEGMENT_ACTIVE : WORKTREE_SEGMENT, "rounded-r-md")
            }
            aria-busy={saving}
            aria-label={accessibleLabel}
          >
            {saving ? (
              <LoaderCircle
                aria-label={t("conversation.stream.worktreeModePicker.saving", "Saving")}
                className="size-3 shrink-0 animate-spin"
              />
            ) : (
              <GitBranchIcon className="size-3 shrink-0" />
            )}
            <SlidingText text={label} className="max-w-[140px]" />
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          </button>
        </AdaptivePopoverTrigger>
      </ShortcutTooltip>
      <AdaptivePopoverContent
        align={variant === "manifest" ? "start" : "end"}
        side="top"
        className="w-80 p-1"
        sheetTitle={t("conversation.stream.worktreeModePicker.sheetTitle", "Where the agent works")}
        sheetTitleVisible
        sheetRows
      >
        {modes.map((m) => (
          <WorktreeModeRow
            key={m}
            mode={m}
            state={state}
            selected={m === mode}
            onPick={handlePick}
          />
        ))}
        <WorktreeModeFooter effectHint={effectHint} enableModeShortcut={enableModeShortcut} />
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
});

/** What the first prompt will do, and the cycle key; nothing when neither applies. */
function WorktreeModeFooter({
  effectHint,
  enableModeShortcut,
}: {
  effectHint?: string | null;
  enableModeShortcut: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (!effectHint && !enableModeShortcut) return null;
  return (
    <div className="mt-1 flex items-start gap-3 border-t px-2.5 py-2">
      {effectHint && (
        <p className="text-xs text-muted-foreground" role="note">
          {effectHint}
        </p>
      )}
      {enableModeShortcut && (
        <span
          {...KBD_HINT_PROPS}
          className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          {t("conversation.stream.worktreeModePicker.cycle", "Cycle")}
          <ResolvedShortcutHint shortcutId="agent-worktree-mode" />
        </span>
      )}
    </div>
  );
}

interface WorktreeModeRowProps {
  mode: WorktreeMode;
  state: BranchWorktreeState;
  selected: boolean;
  onPick: (mode: WorktreeMode) => void;
}

function WorktreeModeRow({ mode, state, selected, onPick }: WorktreeModeRowProps): ReactElement {
  const { t } = useUiTranslation();
  const descriptor = describeWorktreeMode(mode, state, t);
  const disabled = isWorktreeModeDisabled(mode, state);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onPick(mode)}
      data-state={selected ? "checked" : "unchecked"}
      className={cn(
        "flex w-full items-start gap-2 rounded-sm px-2.5 py-2 text-left phone:min-h-11",
        disabled ? "cursor-not-allowed opacity-40" : "hover:bg-accent",
        selected && !disabled && "bg-accent/50",
      )}
    >
      {/* Worktree affordance — mirrors the branch picker's "has worktree" icon.
          Shown for modes that create/reuse a worktree; a spacer keeps the
          project-folder rows aligned. */}
      {modeUsesWorktree(mode) ? (
        <GitBranchIcon
          className="mt-0.5 size-3.5 shrink-0 text-[var(--chip-worktree-fg)]"
          aria-label={t("conversation.stream.worktreeModePicker.usesAWorktree", "Uses a worktree")}
        />
      ) : (
        <span className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium leading-tight">{descriptor.label}</div>
        <div className="text-xs leading-tight text-muted-foreground">
          {disabled ? disabledReason(state, t) : descriptor.description}
        </div>
      </div>
      {selected && <CheckIcon className="size-3.5 shrink-0 text-[var(--chip-worktree-fg)]" />}
    </button>
  );
}

function worktreePickerLabel(
  t: UiTranslator,
  variant: WorktreeModePickerProps["variant"],
  label: string,
): string {
  return variant === "manifest"
    ? t(
        "conversation.stream.worktreeModePicker.whereTheAgentWorks",
        "Where the agent works: {{label}}",
        { label },
      )
    : t(
        "conversation.stream.worktreeModePicker.branchWorktreeBehavior",
        "Branch / worktree behavior",
      );
}

/** Why `branch_worktree` can't apply to this branch (see `isWorktreeModeDisabled`). */
function disabledReason(state: BranchWorktreeState, t: UiTranslator): string {
  const branch =
    state.effectiveBranch ?? t("conversation.stream.worktreeModePicker.thisBranch", "This branch");
  if (!state.isLocal)
    return t(
      "conversation.stream.worktreeModePicker.isARemoteBranchStartFromIt",
      "{{branch}} is a remote branch: start from it in a new worktree instead.",
      { branch },
    );
  return t(
    "conversation.stream.worktreeModePicker.isCheckedOutInTheProjectFolder",
    "{{branch}} is checked out in the project folder, and git can't check a branch out twice. Start from it in a new worktree instead.",
    { branch },
  );
}

/** Short noun for the launch sentence: "<label> from|on <branch>". */
function manifestModeLabel(
  mode: WorktreeMode,
  state: BranchWorktreeState,
  t: UiTranslator,
): string {
  switch (mode) {
    case "on_branch":
      return t("conversation.stream.worktreeModePicker.projectFolder", "Project folder");
    case "branch_worktree":
      return state.hasWorktree
        ? t("conversation.stream.worktreeModePicker.itsWorktree", "Its worktree")
        : t("conversation.stream.worktreeModePicker.newWorktree", "New worktree");
    case "from_branch":
      return t(
        "conversation.stream.worktreeModePicker.newBranchProjectFolder",
        "New branch, project folder",
      );
    case "from_branch_worktree":
      return t("conversation.stream.worktreeModePicker.newWorktree", "New worktree");
  }
}
