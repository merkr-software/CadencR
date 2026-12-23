import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSkillPlacement } from "@/components/composer/SkillPlacement";
import { useProjectGit } from "@/hooks/useProjectGit";
import { applyVirtualSkillConfig } from "@/lib/virtual-skill-config";
import { typedSkillFlags } from "@/lib/virtual-skill-flags";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { Project, SaveScheduleRequest, Schedule, ScheduleTarget } from "@/api/generated";
import {
  draftError,
  draftToInput,
  emptyDraft,
  toDraft,
  type RecurrenceDraft,
} from "@/lib/schedules/recurrence";
import {
  conditionDraftError,
  conditionDraftToInput,
  toConditionDraft,
  type ConditionDraft,
} from "@/lib/schedules/condition";
import { runsOnAnotherMachine, scheduleMachineConflict } from "@/lib/schedules/machine";

export interface ScheduleDraftParams {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  schedule?: Schedule | null;
  initialPrompt?: string;
  /** Set when the editor is opened from a conversation's own composer. The
   *  project rides along because the chips need it: it is what resolves the
   *  command catalog and the conversation's current settings. */
  lockedConversation?: { featureId: number; projectId?: number };
  /** Opens a new schedule that runs this custom action (the Schedules page's
   *  `?action=` link). Ignored when editing an existing schedule. */
  initialAction?: ScheduleActionPreset;
  projects: Project[];
  onSave: (body: SaveScheduleRequest, id?: number) => Promise<unknown>;
  onDelete?: (id: number) => Promise<void>;
}

/** A custom action to preselect, from wherever the user asked to schedule it. */
export interface ScheduleActionPreset {
  projectId: number;
  featureId?: number;
  actionId?: number;
}

export interface ScheduleDraft {
  name: string;
  setName: (name: string) => void;
  prompt: string;
  setPrompt: (prompt: string) => void;
  target: ScheduleTarget;
  setTarget: (target: ScheduleTarget) => void;
  recurrence: RecurrenceDraft;
  setRecurrence: (recurrence: RecurrenceDraft) => void;
  condition: ConditionDraft;
  setCondition: (condition: ConditionDraft) => void;
  /** Captured once per open so `min` and validation don't drift while the
   *  dialog sits open. */
  now: Date;
  /** Changes whenever a different schedule is loaded — remounts the prompt
   *  editor, which is uncontrolled once mounted. */
  formKey: number;
  /** The draft runs a custom action instead of sending a prompt. */
  runsAction: boolean;
  busy: boolean;
  placement: ReturnType<typeof useSchedulePlacement>;
  worktreeError: string | null;
  /** What the target's machine refuses besides a condition, which the
   *  condition editor explains in place. */
  machineError: string | null;
  canSave: boolean;
  save: () => Promise<void>;
  remove: () => Promise<void>;
}

interface DraftSource {
  schedule: Schedule | null | undefined;
  initialPrompt: string | undefined;
  lockedConversation: ScheduleDraftParams["lockedConversation"];
  initialAction: ScheduleActionPreset | undefined;
  projects: Project[];
}

function initialTarget({
  schedule,
  lockedConversation,
  initialAction,
  projects,
}: DraftSource): ScheduleTarget {
  if (schedule) {
    // A stored conversation target has no project (the backend strips it), but
    // the picker browses by project — recover it from the resolved context.
    return {
      ...schedule.target,
      project_id: schedule.target.project_id ?? schedule.context.project_id,
    };
  }
  if (initialAction) {
    return {
      kind: "custom_action",
      project_id: initialAction.projectId,
      feature_id: initialAction.featureId,
      action_id: initialAction.actionId,
    };
  }
  if (lockedConversation) {
    return {
      kind: "conversation",
      feature_id: lockedConversation.featureId,
      project_id: lockedConversation.projectId,
    };
  }
  return { kind: "new_conversation", project_id: projects[0]?.id, worktree_mode: "skip" };
}

/** The editable fields, plus the one-shot load of a schedule into them. */
function useDraftFields() {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState<ScheduleTarget>({ kind: "new_conversation" });
  const [recurrence, setRecurrence] = useState<RecurrenceDraft>(() => emptyDraft());
  const [condition, setCondition] = useState<ConditionDraft>(() => toConditionDraft(null));
  const [now, setNow] = useState(() => new Date());
  const [formKey, setFormKey] = useState(0);

  const load = useCallback((source: DraftSource): void => {
    const { schedule, initialPrompt } = source;
    const opened = new Date();
    setNow(opened);
    setName(schedule?.name ?? "");
    setPrompt(schedule?.prompt ?? initialPrompt ?? "");
    setTarget(initialTarget(source));
    setRecurrence(
      schedule ? toDraft(schedule.recurrence, schedule.next_run_at, opened) : emptyDraft(opened),
    );
    setCondition(toConditionDraft(schedule?.condition));
    // Bumped in the same commit as `setPrompt`, so the editor mounts with the
    // text already in state.
    setFormKey((key) => key + 1);
  }, []);

  // A hook that returns a fresh literal breaks every downstream `useMemo` and
  // `React.memo` (`frontend-performance.md`), and this one feeds the whole
  // editor dialog. The identity is still per-keystroke — `name` and `prompt`
  // are deps — but it holds across the renders those fields didn't cause.
  return useMemo(
    () => ({
      name,
      setName,
      prompt,
      setPrompt,
      target,
      setTarget,
      recurrence,
      setRecurrence,
      condition,
      setCondition,
      now,
      formKey,
      runsAction: target.kind === "custom_action",
      load,
    }),
    [condition, formKey, load, name, now, prompt, recurrence, target],
  );
}

export function useSchedulePlacement(open: boolean, target: ScheduleTarget, prompt: string) {
  const enabled = open && target.kind !== "custom_action" && target.project_id != null;
  const git = useProjectGit(target.project_id, enabled);
  // A run elsewhere works in that machine's copy of the project, not in this folder.
  const skill = useSkillPlacement(prompt, runsOnAnotherMachine(target) ? null : git, enabled);
  return useMemo(() => ({ git, ...skill }), [git, skill]);
}

/** Form state and validation for {@link ScheduleEditorDialog}. */
export function useScheduleDraft({
  open,
  onOpenChange,
  schedule,
  initialPrompt,
  lockedConversation,
  initialAction,
  projects,
  onSave,
  onDelete,
}: ScheduleDraftParams): ScheduleDraft {
  const { t } = useUiTranslation();
  const fields = useDraftFields();
  const { name, prompt, target, setTarget, recurrence, condition, runsAction, load } = fields;
  const [busy, setBusy] = useState(false);

  // Read inside the effect instead of listed as deps: callers build
  // `lockedConversation` and `projects` inline, so those identities change on
  // every parent render. Depending on them re-ran this reset mid-edit — wiping
  // what had been typed and remounting the prompt editor — whenever the
  // conversation behind the dialog re-rendered, which during streaming is
  // constantly.
  const latest = useRef<DraftSource>({
    schedule,
    initialPrompt,
    lockedConversation,
    initialAction,
    projects,
  });
  latest.current = { schedule, initialPrompt, lockedConversation, initialAction, projects };

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    load(latest.current);
    // A different schedule (or none) is a different form; anything else that
    // changes while the dialog sits open is the caller re-rendering, not a new
    // form to load.
  }, [open, schedule?.id, initialPrompt, initialAction?.actionId, load]);

  // The project list can still be loading when the dialog opens, which would
  // leave a new-conversation draft with no project. Fill it in once, without
  // ever overwriting a choice the user has made.
  const firstProjectId = projects[0]?.id;
  useEffect(() => {
    if (!open || firstProjectId == null) return;
    setTarget((current) =>
      current.kind === "new_conversation" && current.project_id == null
        ? { ...current, project_id: firstProjectId }
        : current,
    );
  }, [open, firstProjectId, setTarget]);

  const placement = useSchedulePlacement(open, target, prompt);
  const { worktreeError, machineError, canSave } = validate(t, fields, busy, placement);

  const save = useCallback(async (): Promise<void> => {
    if (!canSave) return;
    setBusy(true);
    const skill = placement.configurable;
    const outgoing =
      placement.projectOnly &&
      skill?.parameters.worktrees.includes("project") &&
      !typedSkillFlags(prompt, skill).worktree
        ? applyVirtualSkillConfig(prompt, skill, { worktree: "project" })
        : prompt;
    try {
      await onSave(
        {
          name: name.trim() || undefined,
          // An action sends no prompt and is never gated on a command.
          prompt: runsAction ? "" : outgoing.trim(),
          target,
          recurrence: draftToInput(recurrence),
          condition: runsAction ? null : conditionDraftToInput(condition),
          enabled: schedule?.enabled ?? true,
        },
        schedule?.id,
      );
      onOpenChange(false);
    } catch {
      // useSchedules surfaces the toast; keep the dialog open to retry.
      setBusy(false);
    }
  }, [
    canSave,
    condition,
    name,
    onOpenChange,
    onSave,
    placement,
    prompt,
    recurrence,
    runsAction,
    schedule,
    target,
  ]);

  const remove = useCallback(async (): Promise<void> => {
    if (!schedule || !onDelete) return;
    setBusy(true);
    try {
      await onDelete(schedule.id);
      onOpenChange(false);
    } catch {
      setBusy(false);
    }
  }, [onDelete, onOpenChange, schedule]);

  return useMemo(
    () => ({ ...fields, busy, placement, worktreeError, machineError, canSave, save, remove }),
    [busy, canSave, fields, machineError, placement, remove, save, worktreeError],
  );
}

/**
 * Whether the run's worktree can be made: a folder without a branch has none
 * to start from ("unavailable"). This folder's Git state says nothing about
 * another machine's copy.
 */
function worktreeCheck(
  target: ScheduleTarget,
  folderBranch: string | undefined,
): "ok" | "unavailable" | "missing_branch" {
  if (target.kind !== "new_conversation") return "ok";
  if (target.worktree_mode !== "reuse" && target.worktree_mode !== "new") return "ok";
  if (!folderBranch && !runsOnAnotherMachine(target)) return "unavailable";
  const missing = target.worktree_mode === "reuse" && !target.reuse_branch?.trim();
  return missing ? "missing_branch" : "ok";
}

/** What stops a save, in the order the user can act on it. */
function validate(
  t: UiTranslator,
  { target, prompt, recurrence, condition, now, runsAction }: ReturnType<typeof useDraftFields>,
  busy: boolean,
  placement: ScheduleDraft["placement"],
): { worktreeError: string | null; machineError: string | null; canSave: boolean } {
  const missingTarget =
    target.kind === "new_conversation"
      ? !target.project_id
      : !target.feature_id || (runsAction && !target.action_id);
  const worktree = worktreeCheck(target, placement.git.branch);
  // The backend rejects a reuse target with no branch; say so before the save
  // round-trip rather than after it.
  const worktreeError =
    worktree === "missing_branch"
      ? t(
          "schedules.editor.missingReuseBranch",
          "Pick the branch whose worktree the run should use.",
        )
      : null;
  // The service refuses these on another machine; block them here too.
  const machineConflict = scheduleMachineConflict(target, !runsAction && condition.enabled);
  const canSave =
    !busy &&
    !placement.notice &&
    !draftError(recurrence, now) &&
    worktree === "ok" &&
    machineConflict === null &&
    !missingTarget &&
    (runsAction || (!conditionDraftError(condition) && prompt.trim().length > 0));
  return { worktreeError, machineError: machineConflictMessage(t, machineConflict), canSave };
}

function machineConflictMessage(
  t: UiTranslator,
  conflict: ReturnType<typeof scheduleMachineConflict>,
): string | null {
  switch (conflict) {
    case "kind":
      return t(
        "schedules.editor.machineNeedsNewConversation",
        "Only a schedule that starts a new conversation can run on another machine.",
      );
    case "profile":
      return t(
        "schedules.editor.machineProfile",
        "A profile is one of this machine's. Choose This machine to run with it.",
      );
    default:
      return null;
  }
}
