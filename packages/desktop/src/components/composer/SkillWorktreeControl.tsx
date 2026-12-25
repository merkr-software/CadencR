import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useState, type ReactElement, type SetStateAction } from "react";
import {
  Check,
  ChevronDown,
  CloudUploadIcon,
  FolderIcon,
  GitBranchIcon,
  GitForkIcon,
} from "lucide-react";
import type { SkillWorktree } from "@/api/generated";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useWizardShortcut } from "./useSkillWizardFocus";

/** Where a spawned session works, as the skill wizard offers it. */
const WORKTREE_OPTIONS: Record<
  SkillWorktree,
  {
    label: (t: UiTranslator) => string;
    description: (t: UiTranslator) => string;
    icon: typeof GitBranchIcon;
  }
> = {
  same: {
    label: (t) => t("conversation.composer.virtualSkillWizard.sameWorktree", "Same worktree"),
    description: (t) =>
      t(
        "conversation.composer.virtualSkillWizard.sameWorktreeDescription",
        "Works in this conversation's worktree and sees its uncommitted changes.",
      ),
    icon: GitBranchIcon,
  },
  new: {
    label: (t) => t("conversation.composer.virtualSkillWizard.newWorktree", "New worktree"),
    description: (t) =>
      t(
        "conversation.composer.virtualSkillWizard.newWorktreeDescription",
        "A fresh worktree on a new branch from the current one.",
      ),
    icon: GitForkIcon,
  },
  pushed: {
    label: (t) => t("conversation.composer.virtualSkillWizard.pushedBranch", "Same branch, pushed"),
    description: (t) =>
      t(
        "conversation.composer.virtualSkillWizard.pushedBranchDescription",
        "This branch is pushed, then the other machine fetches it into a worktree.",
      ),
    icon: CloudUploadIcon,
  },
  project: {
    label: (t) => t("conversation.composer.virtualSkillWizard.projectFolder", "Project folder"),
    description: (t) =>
      t(
        "conversation.composer.virtualSkillWizard.projectFolderDescription",
        "The project's main checkout, without a worktree.",
      ),
    icon: FolderIcon,
  },
};

export function SkillWorktreeControl({
  options,
  value,
  onChange,
  shortcutsActive,
}: {
  options: readonly SkillWorktree[];
  value: SkillWorktree;
  onChange: (worktree: SetStateAction<SkillWorktree>) => void;
  shortcutsActive: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const cycleKeys = useShortcutKeys("agent-worktree-mode");
  const active = WORKTREE_OPTIONS[value];
  const label = t(
    "conversation.composer.virtualSkillWizard.worktreeLocation",
    "Where it works: {{location}}",
    { location: active.label(t) },
  );
  // The composer's worktree chord, cycling in place like the session's picker.
  useWizardShortcut(
    "agent-worktree-mode",
    () => onChange((current) => options[(options.indexOf(current) + 1) % options.length]),
    shortcutsActive,
  );
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <ShortcutTooltip
        label={label}
        keys={shortcutsActive ? cycleKeys : undefined}
        disabled={open}
        className="min-w-0"
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="composer-instrument min-w-0 gap-1.5 text-foreground"
            aria-label={label}
          >
            <active.icon className="size-3.5 shrink-0 text-[var(--chip-worktree-fg)]" aria-hidden />
            <span className="truncate">{active.label(t)}</span>
            <ChevronDown className="size-3 shrink-0 opacity-50" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </ShortcutTooltip>
      <DropdownMenuContent side="top" align="start" className="w-72 p-1">
        <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
          {t("conversation.composer.virtualSkillWizard.whereItWorks", "Where it works")}
        </DropdownMenuLabel>
        {options.map((option, index) => {
          const entry = WORKTREE_OPTIONS[option];
          return (
            <DropdownMenuItem
              key={option}
              onSelect={() => onChange(option)}
              className="items-start gap-2.5 py-2"
            >
              <entry.icon
                className="mt-0.5 size-3.5 shrink-0 text-[var(--chip-worktree-fg)]"
                aria-hidden
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[13px] font-medium">
                  {entry.label(t)}
                  {index === 0 && (
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                      {t("conversation.composer.virtualSkillWizard.default", "Default")}
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">{entry.description(t)}</span>
              </span>
              {option === value && <Check className="mt-0.5 size-3.5 shrink-0" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
