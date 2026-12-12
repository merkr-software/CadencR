import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import type { ReactNode } from "react";
import { Eraser, GitBranch, TerminalSquare } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ShellTerminalFrame } from "@/components/ShellTerminalFrame";
import { IconTile, type IconTileTint } from "./IconTile";
import { useDebouncedCallback } from "@/hooks/useDebouncedCallback";
import { useSyncedSettingInput } from "@/hooks/useSyncedSettingInput";

/** Project setting keys owned by these fields. */
export const WORKTREE_SETUP_KEYS = {
  branchPrefix: "branch_prefix",
  setupWorktree: "setup_worktree",
  destroyWorktree: "destroy_worktree",
} as const;

export type WorktreeSetupKey = (typeof WORKTREE_SETUP_KEYS)[keyof typeof WORKTREE_SETUP_KEYS];

/**
 * Branch-prefix + worktree setup/destroy command inputs for a project, with
 * the same debounced autosave used everywhere. Shared by the project Settings
 * dialog (Git & Automation section) and the new-project onboarding modal so
 * the two stay in lockstep. Callers own the surrounding card/section chrome.
 */
export function WorktreeSetupFields({
  resetKeyPrefix,
  branchPrefix,
  setupWorktree,
  destroyWorktree,
  onSave,
  includeBranchPrefix = true,
  includeDestroyCommands = true,
}: {
  /** Scopes the local-input reset key (e.g. the project id) so switching
   *  projects re-seeds from the new remote value. */
  resetKeyPrefix: string;
  branchPrefix: string | undefined;
  setupWorktree: string | undefined;
  destroyWorktree?: string | undefined;
  onSave: (key: WorktreeSetupKey, value: string) => void;
  /** Show the branch-prefix input above the setup commands. Off in the
   *  new-project onboarding modal, which only collects setup commands. */
  includeBranchPrefix?: boolean;
  /** Show the destroy commands below the setup commands. Off in the
   *  new-project onboarding modal. */
  includeDestroyCommands?: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <>
      {includeBranchPrefix ? (
        <>
          <BranchPrefixField
            resetKeyPrefix={resetKeyPrefix}
            branchPrefix={branchPrefix}
            onSave={onSave}
          />
          <div className="border-t border-border" />
        </>
      ) : null}

      <CommandsField
        settingKey={WORKTREE_SETUP_KEYS.setupWorktree}
        resetKey={`${resetKeyPrefix}:setup_worktree`}
        value={setupWorktree}
        onSave={onSave}
        icon={<TerminalSquare className="size-4" />}
        tint="green"
        title={t("project.worktreeSetupFields.worktreeSetupCommands", "Worktree setup commands")}
        description={t(
          "project.worktreeSetupFields.commandsDescription",
          "Shell commands to run after creating a worktree (one per line).",
        )}
        subtitle={t("project.worktreeSetupFields.oneCommandPerLine", "one command per line")}
        placeholder={"pnpm install\ncp packages/service/.env.example packages/service/.env"}
      />

      {includeDestroyCommands ? (
        <CommandsField
          settingKey={WORKTREE_SETUP_KEYS.destroyWorktree}
          resetKey={`${resetKeyPrefix}:destroy_worktree`}
          value={destroyWorktree}
          onSave={onSave}
          icon={<Eraser className="size-4" />}
          tint="orange"
          title={t(
            "project.worktreeSetupFields.worktreeDestroyCommands",
            "Worktree destroy commands",
          )}
          description={
            <UiTrans
              i18nKey="project.worktreeSetupFields.destroyCommandsDescription"
              defaults="Your own cleanup, run inside the worktree <strong>before</strong> CadencR deletes it (one per line). If a command fails, the worktree is kept."
              components={{ strong: <strong className="font-semibold text-foreground" /> }}
            />
          }
          subtitle={t(
            "project.worktreeSetupFields.runsBeforeRemoval",
            "runs before the worktree is removed · one command per line",
          )}
          placeholder={"docker compose down\ndropdb --if-exists myapp_dev"}
        />
      ) : null}
    </>
  );
}

function BranchPrefixField({
  resetKeyPrefix,
  branchPrefix,
  onSave,
}: {
  resetKeyPrefix: string;
  branchPrefix: string | undefined;
  onSave: (key: WorktreeSetupKey, value: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const input = useSyncedSettingInput(branchPrefix, `${resetKeyPrefix}:branch_prefix`);
  const commit = useDebouncedCallback((next: string): void => {
    if (next !== (branchPrefix ?? "")) onSave(WORKTREE_SETUP_KEYS.branchPrefix, next);
  }, 400);
  // Scoped so two instances (unlikely, but the component is shared) don't emit
  // a duplicate DOM id / broken label association.
  const id = `branch-prefix-${resetKeyPrefix}`;

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {t("project.worktreeSetupFields.branchPrefix", "Branch prefix")}
      </label>
      <p className="text-xs text-muted-foreground">
        {t(
          "project.worktreeSetupFields.branchPrefixDescription",
          "Prefix added to worktree branch names.",
        )}
      </p>
      <div className="flex items-center gap-2">
        <IconTile tint="cyan">
          <GitBranch className="size-4" />
        </IconTile>
        <Input
          id={id}
          placeholder={t("project.worktreeSetupFields.branchPrefixExample", "e.g. feature/")}
          value={input.value}
          onChange={(e) => {
            input.setValue(e.target.value);
            commit(e.target.value);
          }}
          className="h-8 text-sm"
        />
      </div>
    </div>
  );
}

/** A multi-line shell command setting, saved 600 ms after the last edit. */
function CommandsField({
  settingKey,
  resetKey,
  value,
  onSave,
  icon,
  tint,
  title,
  description,
  subtitle,
  placeholder,
}: {
  settingKey: WorktreeSetupKey;
  resetKey: string;
  value: string | undefined;
  onSave: (key: WorktreeSetupKey, value: string) => void;
  icon: ReactNode;
  tint: IconTileTint;
  title: string;
  description: ReactNode;
  subtitle: string;
  placeholder: string;
}): React.JSX.Element {
  const input = useSyncedSettingInput(value, resetKey);
  const commit = useDebouncedCallback((next: string): void => {
    if (next !== (value ?? "")) onSave(settingKey, next);
  }, 600);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <IconTile tint={tint}>{icon}</IconTile>
        <div>
          <div className="text-sm font-medium">{title}</div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <ShellTerminalFrame subtitle={subtitle} bodyClassName="p-0">
        <Textarea
          aria-label={title}
          placeholder={placeholder}
          rows={4}
          value={input.value}
          onChange={(e) => {
            input.setValue(e.target.value);
            commit(e.target.value);
          }}
          className="min-h-24 resize-y rounded-none border-0 bg-[var(--block-bash-body-bg)] font-mono text-xs leading-relaxed text-[var(--block-bash-fg)] placeholder:text-muted-foreground/60 focus-visible:ring-0 focus-visible:ring-offset-0"
        />
      </ShellTerminalFrame>
    </div>
  );
}
