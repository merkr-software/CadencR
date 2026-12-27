import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ShellTerminalFrame } from "@/components/ShellTerminalFrame";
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
 * dialog (Git & Automation page) and the new-project onboarding modal so
 * the two stay in lockstep. Rows for a `SettingsCard`, which the caller owns.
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
    <div className="@container">
      {includeBranchPrefix ? (
        <BranchPrefixField
          resetKeyPrefix={resetKeyPrefix}
          branchPrefix={branchPrefix}
          onSave={onSave}
        />
      ) : null}

      <CommandsField
        settingKey={WORKTREE_SETUP_KEYS.setupWorktree}
        resetKey={`${resetKeyPrefix}:setup_worktree`}
        value={setupWorktree}
        onSave={onSave}
        title={t("project.worktreeSetupFields.worktreeSetupCommands", "Worktree setup commands")}
        description={t(
          "project.worktreeSetupFields.commandsDescription",
          "Shell commands to run after creating a worktree (one per line).",
        )}
        placeholder={"pnpm install\ncp packages/service/.env.example packages/service/.env"}
      />

      {includeDestroyCommands ? (
        <CommandsField
          settingKey={WORKTREE_SETUP_KEYS.destroyWorktree}
          resetKey={`${resetKeyPrefix}:destroy_worktree`}
          value={destroyWorktree}
          onSave={onSave}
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
          placeholder={"docker compose down\ndropdb --if-exists myapp_dev"}
        />
      ) : null}
    </div>
  );
}

/**
 * A setting whose control needs width: the label and its explanation in a
 * narrow column, the control in the rest, stacked when the card is narrow.
 */
function WideFieldRow({
  htmlFor,
  label,
  description,
  children,
}: {
  htmlFor: string;
  label: string;
  description: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="grid gap-x-6 gap-y-3 border-t border-border px-5 py-4 first:border-t-0 @xl:grid-cols-[13rem_minmax(0,1fr)]">
      <div>
        <label htmlFor={htmlFor} className="block text-sm leading-snug font-medium text-pretty">
          {label}
        </label>
        <p className="mt-1 text-xs leading-snug text-pretty text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Debounced save that still writes the last edit when the field unmounts first. */
function useAutosave(save: (value: string) => void, delayMs: number): (value: string) => void {
  const pendingRef = useRef<string | null>(null);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);
  const saveLater = useDebouncedCallback((value: string): void => {
    pendingRef.current = null;
    saveRef.current(value);
  }, delayMs);
  useEffect(
    () => () => {
      if (pendingRef.current !== null) saveRef.current(pendingRef.current);
      pendingRef.current = null;
    },
    [],
  );
  return useCallback(
    (value: string): void => {
      pendingRef.current = value;
      saveLater(value);
    },
    [saveLater],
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
  const commit = useAutosave((next) => {
    if (next !== (branchPrefix ?? "")) onSave(WORKTREE_SETUP_KEYS.branchPrefix, next);
  }, 400);
  const id = useId();

  return (
    <WideFieldRow
      htmlFor={id}
      label={t("project.worktreeSetupFields.branchPrefix", "Branch prefix")}
      description={t(
        "project.worktreeSetupFields.branchPrefixDescription",
        "Prefix added to worktree branch names.",
      )}
    >
      <Input
        id={id}
        placeholder={t("project.worktreeSetupFields.branchPrefixExample", "e.g. feature/")}
        value={input.value}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          input.setValue(e.target.value);
          commit(e.target.value);
        }}
        className="h-8 max-w-64 font-mono text-xs phone:h-11 phone:max-w-none"
      />
    </WideFieldRow>
  );
}

/** A multi-line shell command setting, saved 600 ms after the last edit. */
function CommandsField({
  settingKey,
  resetKey,
  value,
  onSave,
  title,
  description,
  placeholder,
}: {
  settingKey: WorktreeSetupKey;
  resetKey: string;
  value: string | undefined;
  onSave: (key: WorktreeSetupKey, value: string) => void;
  title: string;
  description: ReactNode;
  placeholder: string;
}): React.JSX.Element {
  const input = useSyncedSettingInput(value, resetKey);
  const commit = useAutosave((next) => {
    if (next !== (value ?? "")) onSave(settingKey, next);
  }, 600);
  const id = useId();

  return (
    <WideFieldRow htmlFor={id} label={title} description={description}>
      <ShellTerminalFrame className="focus-within:border-ring">
        <Textarea
          id={id}
          placeholder={placeholder}
          rows={4}
          value={input.value}
          spellCheck={false}
          onChange={(e) => {
            input.setValue(e.target.value);
            commit(e.target.value);
          }}
          className="block min-h-24 resize-y rounded-none border-0 bg-[var(--block-bash-body-bg)] font-mono shadow-none text-xs leading-relaxed text-[var(--block-bash-fg)] placeholder:text-muted-foreground/60 focus-visible:ring-0 focus-visible:ring-offset-0"
        />
      </ShellTerminalFrame>
    </WideFieldRow>
  );
}
