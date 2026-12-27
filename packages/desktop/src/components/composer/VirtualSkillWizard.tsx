import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useContext, type ReactElement, type RefObject } from "react";
import { FolderIcon, GitForkIcon, Loader2 } from "lucide-react";
import type { VirtualSkillPayload } from "@/api/generated";
import { CadencrLogo } from "@/components/CadencrLogo";
import { KBD_HINT_PROPS, KbdShortcut, ResolvedShortcutHint } from "@/components/KbdShortcut";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { SkillDescription } from "./SkillDescription";
import { SkillPlacementNotice } from "./SkillPlacement";
import { cn } from "@/lib/utils";
import {
  offersVirtualSkillMachine,
  resolveSkillWorktree,
  virtualSkillFlags,
  virtualSkillWorktrees,
  withVirtualSkillMachine,
  type VirtualSkillConfig,
  type VirtualSkillConfigUpdate,
} from "@/lib/virtual-skill-config";
import { besideTypedMembers, type TypedSkillFlags } from "@/lib/virtual-skill-flags";
import { SkillWorktreeControl } from "./SkillWorktreeControl";
import { VirtualSkillAgentControls } from "./VirtualSkillAgentControls";
import { VirtualSkillMembers } from "./VirtualSkillMembers";
import {
  SkillMachineControl,
  SkillMachineHint,
  useSkillMachines,
} from "./VirtualSkillMachineControl";
import { autoLanding, type SkillPlacementContext } from "./resolve-skill-machine";
import { SkillWizardSection, useSkillWizardFocus } from "./useSkillWizardFocus";
import type { VirtualSkillWizardState } from "./useVirtualSkillWizard";

/**
 * A section of the composer card's stack while the draft invokes a
 * configurable `/cadencr:*` skill: what the skill does, in full, and the
 * composer's own instruments to configure the sessions it spawns. The choices
 * are written into the prompt as flags when it is sent.
 */
export const VirtualSkillWizard = memo(function VirtualSkillWizard({
  state,
  editorRef,
  shortcutsEnabled,
}: {
  state: VirtualSkillWizardState;
  /** The prompt the wizard hands the keys back to. */
  editorRef: RefObject<PromptEditorHandle | null>;
  shortcutsEnabled: boolean;
}): ReactElement | null {
  if (state.status === "none") return null;
  if (state.status !== "ready") return <SkillPlacementNotice state={state} />;
  return (
    <ReadyWizard
      skill={state.skill}
      config={state.config}
      setConfig={state.setConfig}
      typed={state.typed}
      membersMachine={state.membersMachine}
      isSaving={state.isSaving}
      placement={state.placement}
      editorRef={editorRef}
      shortcutsEnabled={shortcutsEnabled}
    />
  );
});

function WizardHeader({
  skill,
  active,
}: {
  skill: VirtualSkillPayload;
  active: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <header className="flex min-w-0 items-center gap-2">
      <CadencrLogo className="size-4 shrink-0" />
      <span className="shrink-0 font-mono text-[12.5px] font-semibold text-foreground">
        /{skill.command}
      </span>
      {skill.argument_hint ? (
        <span
          className="min-w-0 truncate rounded border border-dashed border-border px-1.5 py-px text-[11.5px] text-muted-foreground"
          title={t(
            "conversation.composer.virtualSkillWizard.whatToTypeAfterTheCommand",
            "What to type after the command",
          )}
        >
          {skill.argument_hint}
        </span>
      ) : null}
      <span className="flex-1" />
      <KeysOwner active={active} />
    </header>
  );
}

function ReadyWizard({
  skill,
  config,
  setConfig,
  typed,
  membersMachine,
  isSaving,
  placement,
  editorRef,
  shortcutsEnabled,
}: {
  skill: VirtualSkillPayload;
  config: VirtualSkillConfig;
  setConfig: (config: VirtualSkillConfigUpdate) => void;
  typed: TypedSkillFlags;
  membersMachine: string | undefined;
  isSaving: boolean;
  placement: SkillPlacementContext;
  editorRef: RefObject<PromptEditorHandle | null>;
  shortcutsEnabled: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const focus = useSkillWizardFocus({ editorRef, shortcutsEnabled });
  // The composer's shortcuts set the spawned session only while it has focus.
  const keysHere = shortcutsEnabled && focus.active;
  const git = useContext(WorkspaceGitContext);
  const canChooseWorktree = !git || !!git.branch;
  return (
    <SkillWizardSection.Provider value={focus.section}>
      <section
        {...focus.sectionProps}
        data-virtual-skill-wizard
        data-keys-active={focus.active || undefined}
        aria-label={t(
          "conversation.composer.virtualSkillWizard.configureCommand",
          "Configure /{{command}}",
          { command: skill.command },
        )}
        data-stack-tone="neutral"
        // Holding the keys, it hands the whole stack the focused-card border
        // (`composer.css`): one of wizard and card owns them at a time.
        className={cn(
          "@container flex shrink-0 flex-col gap-2 px-2.5 pt-2.5 pb-2.5 transition-colors duration-150",
          focus.active && "bg-muted/45",
        )}
      >
        {/* 1 · How it reads when typed: the command, then the slot to fill. */}
        <WizardHeader skill={skill} active={focus.active} />
        {/* 2 · What it does: its gist leading, the rest folded to two lines. */}
        <SkillDescription
          gist={skill.description}
          details={
            canChooseWorktree || skill.parameters.members
              ? skill.details
              : t("workspace.git.newSessionFolder", "The new session will work in this folder.")
          }
        />
        {/* 3 · Who takes part, for a skill that puts one task to several models. */}
        {skill.parameters.members && (
          <VirtualSkillMembers
            members={config.members}
            rounds={config.rounds}
            typed={typed}
            needs={skill.parameters.members}
            machine={membersMachine}
            onChange={setConfig}
            shortcutsActive={keysHere}
          />
        )}
        {/* 4 · How it runs: the instruments, on their own surface, against the card. */}
        <SpawnedSessionStrip
          skill={skill}
          config={besideTypedMembers(config, typed)}
          setConfig={setConfig}
          isSaving={isSaving}
          placement={placement}
          canChooseWorktree={canChooseWorktree}
          shortcutsActive={keysHere}
        />
      </section>
    </SkillWizardSection.Provider>
  );
}

function SpawnedSessionStrip({
  skill,
  config,
  setConfig,
  isSaving,
  placement,
  canChooseWorktree,
  shortcutsActive,
}: {
  skill: VirtualSkillPayload;
  config: VirtualSkillConfig;
  setConfig: (config: VirtualSkillConfigUpdate) => void;
  isSaving: boolean;
  placement: SkillPlacementContext;
  /** A folder without a branch has no worktree to offer, and nothing another machine could fetch. */
  canChooseWorktree: boolean;
  shortcutsActive: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const offersMachine = canChooseWorktree && offersVirtualSkillMachine(skill);
  const machines = useSkillMachines(
    offersMachine,
    config.target?.providerId,
    placement,
    config.machine,
  );
  // With Auto, show the worktree choices and flags of the machine it picks now.
  const ranking = machines.status === "ready" ? machines.placement : null;
  const shown = autoLanding(skill, config, ranking);
  const worktrees = virtualSkillWorktrees(skill, shown);
  const title = skill.parameters.members
    ? t("conversation.composer.virtualSkillMembers.workIn", "Members work in")
    : t("conversation.composer.virtualSkillWizard.spawnedSession", "Spawned session");
  return (
    <>
      <div
        role="group"
        aria-busy={isSaving || undefined}
        aria-label={title}
        // A composer zone: its groups get the composer's hairlines between them.
        data-composer-zone
        className="flex min-w-0 flex-wrap items-center gap-0.5 rounded-md border border-border/60 bg-background/70 py-0.5 pr-1 pl-2.5"
      >
        <span className="mr-1 text-[11px] font-medium text-muted-foreground">{title}</span>
        {skill.parameters.agent && (
          <VirtualSkillAgentControls
            config={config}
            onChange={setConfig}
            shortcutsActive={shortcutsActive}
          />
        )}
        {offersMachine && (
          <SkillMachineControl
            machines={machines}
            value={config.machine}
            onChange={(machine) =>
              setConfig((current) => withVirtualSkillMachine(skill, current, machine))
            }
          />
        )}
        {skill.parameters.members && <MembersPlace own={skill.parameters.worktrees[0] === "new"} />}
        {canChooseWorktree && worktrees.length > 1 && (
          <span data-composer-group className="flex items-center">
            <SkillWorktreeControl
              options={worktrees}
              value={resolveSkillWorktree(worktrees, shown.worktree)}
              onChange={(next) =>
                setConfig((current) => {
                  const { worktree } = autoLanding(skill, current, ranking);
                  return {
                    ...current,
                    worktree:
                      typeof next === "function"
                        ? next(resolveSkillWorktree(worktrees, worktree))
                        : next,
                  };
                })
              }
              shortcutsActive={shortcutsActive}
            />
          </span>
        )}
        <WizardFlagsStatus isSaving={isSaving} flags={virtualSkillFlags(skill, shown)} />
      </div>
      {offersMachine && <SkillMachineHint machines={machines} value={config.machine} />}
    </>
  );
}

/** Where members work is part of what the skill is: told, not chosen. */
function MembersPlace({ own }: { own: boolean }): ReactElement {
  const { t } = useUiTranslation();
  const Icon = own ? GitForkIcon : FolderIcon;
  return (
    <span className="flex min-h-7 items-center gap-1.5 px-1 text-[12px] font-medium text-foreground">
      <Icon className="size-3.5 shrink-0 text-[var(--chip-worktree-fg)]" aria-hidden />
      {own
        ? t("conversation.composer.virtualSkillMembers.ownWorktree", "A new worktree each")
        : t("conversation.composer.virtualSkillMembers.sameFolder", "This conversation's folder")}
    </span>
  );
}

function WizardFlagsStatus({
  isSaving,
  flags,
}: {
  isSaving: boolean;
  flags: readonly string[];
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (!isSaving && flags.length === 0) return null;
  return (
    // What Send writes after the command, counted; the exact flags on hover.
    <span className="ml-auto flex shrink-0 items-center gap-1.5 pr-1.5 font-mono text-[11px] text-muted-foreground">
      {isSaving && (
        <Loader2
          className="size-3 animate-spin"
          role="status"
          aria-label={t("common.saving", "Saving…")}
        />
      )}
      {flags.length > 0 && (
        <span
          title={t(
            "conversation.composer.virtualSkillWizard.flagsHint",
            "Added after the command: {{flags}}",
            { flags: flags.join(" ") },
          )}
        >
          {t("conversation.composer.virtualSkillWizard.flagCount", {
            count: flags.length,
            defaultValue_one: "+{{count}} flag",
            defaultValue_other: "+{{count}} flags",
          })}
          <span className="sr-only">: {flags.join(" ")}</span>
        </span>
      )}
    </span>
  );
}

/**
 * Who the composer's keys drive right now. From the prompt: the shortcut that
 * enters the wizard. In the wizard: that its keys set the spawned session, and
 * how to get back.
 */
function KeysOwner({ active }: { active: boolean }): ReactElement {
  const { t } = useUiTranslation();
  if (!active) {
    return (
      // A key hint means nothing on a touch screen.
      <span
        {...KBD_HINT_PROPS}
        className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground"
      >
        <ResolvedShortcutHint shortcutId="agent-skill-wizard" />
        <span className="@max-[30rem]:hidden">
          {t("conversation.composer.virtualSkillWizard.configure", "Configure")}
        </span>
      </span>
    );
  }
  return (
    <span
      {...KBD_HINT_PROPS}
      className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground"
      role="status"
    >
      <span className="text-foreground/85 @max-[30rem]:hidden">
        {t(
          "conversation.composer.virtualSkillWizard.shortcutsSetTheSpawnedSession",
          "Shortcuts set the spawned session",
        )}
      </span>
      <KbdShortcut keys={["Esc"]} variant="hint" />
      <span>{t("conversation.composer.virtualSkillWizard.prompt", "Prompt")}</span>
    </span>
  );
}
