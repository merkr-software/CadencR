import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { AgentSessionHandle } from "@/components/agent-session";
import type { FeatureTerminalTabHandle } from "@/components/FeatureTerminalTab";
import { useGetFeatureSettings, useListProjects } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { useProjectGit, type ProjectGit } from "@/hooks/useProjectGit";
import { useAgentLetterFocus } from "@/hooks/useAgentLetterFocus";
import { useScopedShortcut } from "@/hooks/useShortcut";
import { focusInSkillWizard } from "@/components/composer/skill-wizard-focus";
import { nextThinkingEffort } from "@/shared/thinking-effort";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { FeatureEditorTabHandle } from "@/components/editor/FeatureEditorTab";
import type { WorktreeStatus } from "@/types/workflow";
import type { SessionControls } from "@/components/WebSocketSessionControls";
import { applyThinkingEffort } from "@/components/sessionThinkingEffort";
import { hasPendingWorktreeChoice } from "@/lib/default-worktree-mode";
import { PROVIDER_IDS } from "@/lib/providers";
import { useFeatureWorktreePath } from "@/hooks/useFeatureWorktreePath";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import {
  selectWorkspaceSessionState,
  type WorkspaceSessionState,
} from "@/hooks/ws-session-snapshot";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
export { useSessionControls } from "@/components/WebSocketSessionControls";

/** The selected native profile to attach to an outgoing prompt when supported. */
export function claudeProfileForPrompt(controls: SessionControls): string | undefined {
  return controls.supportsProfiles || controls.activeProviderId === PROVIDER_IDS.CLAUDE_CODE
    ? controls.claudeProfile.promptProfile
    : undefined;
}

/**
 * The profile a conversation started on another machine carries: only one the
 * user picked here. Without a pick, that machine uses its own active profile.
 */
export function launchProfileForPrompt(
  controls: SessionControls,
  explicit: string | undefined,
): string | undefined {
  const picked = explicit ?? claudeProfileForPrompt(controls);
  return picked !== undefined && picked !== controls.claudeProfile.activeClaudeProfile
    ? picked
    : undefined;
}

interface SessionRefs {
  agent: RefObject<AgentSessionHandle | null>;
  terminal: RefObject<FeatureTerminalTabHandle | null>;
  editor: RefObject<FeatureEditorTabHandle | null>;
}
interface SessionFeatureData {
  projectPath: string;
  projectName: string | undefined;
  /** Git-verified feature worktree; `null` in the project root, `undefined` while unresolved. */
  worktreePath: string | null | undefined;
  gitBranch: string | undefined;
  git: ProjectGit;
  defaultBranch: string | undefined;
  needsFolderChoice: boolean;
  featureSettings: Record<string, string>;
  /** The fields of the session entry the workspace reads; not its transcript. */
  session: WorkspaceSessionState;
  effectiveCwd: string;
  worktreeStatus: WorktreeStatus;
  worktreeBranch: string | null;
  requestSlashCommands: ReturnType<typeof useWsSessionStore.getState>["requestSlashCommands"];
  handleRetryWorktreeSetup: () => void;
}

export function useSessionRefs(): SessionRefs {
  const agent = useRef<AgentSessionHandle>(null);
  const terminal = useRef<FeatureTerminalTabHandle>(null);
  const editor = useRef<FeatureEditorTabHandle>(null);
  return useMemo(() => ({ agent, terminal, editor }), []);
}

export function useSessionFeatureData(
  sessionId: string,
  cwd: string,
  featureId: number,
  projectId: number,
  options?: { gitMetadataEnabled?: boolean; projectLookupEnabled?: boolean; embedded?: boolean },
): SessionFeatureData {
  const gitMetadataEnabled = options?.gitMetadataEnabled ?? true;
  const projectLookupEnabled = options?.projectLookupEnabled ?? true;
  const projectsQuery = useListProjects({
    query: { enabled: projectLookupEnabled },
  });
  const project = projectsQuery.data?.find((p) => p.id === projectId);
  const projectPath = project?.path;
  const projectName = project?.name;
  const worktreePath = useFeatureWorktreePath(featureId, projectId);
  // An embedded card normally defers side-tab work. Only a fresh
  // conversation also needs the working copy decision for its composer.
  const session = useWorkspaceSessionSelector(sessionId, selectWorkspaceSessionState);
  const needsPlacement = options?.embedded && session.isNewConversation;
  const { data: featureSettingsData } = useGetFeatureSettings(featureId);
  const featureSettings = useMemo(
    () => settingsArrayToMap(featureSettingsData),
    [featureSettingsData],
  );
  const pendingWorktree = hasPendingWorktreeChoice(featureSettings);
  const git = useProjectGit(
    projectId,
    gitMetadataEnabled || needsPlacement === true || pendingWorktree,
  );
  const requestSlashCommands = useWsSessionStore((state) => state.requestSlashCommands);
  const retryWorktreeSetup = useWsSessionStore((state) => state.retryWorktreeSetup);
  // The recorded branch wins over the WS push: a provisional branch's rename
  // updates only the record (see `useWorktreeSetup`).
  const recordedOrLiveBranch = featureSettings.worktree_branch ?? session.worktreeBranch;
  const gitBranch = git.hasGit ? (recordedOrLiveBranch ?? git.branch) : undefined;
  const effectiveCwd =
    worktreePath === undefined
      ? (session.worktreePath ?? featureSettings.worktree_path ?? cwd)
      : (worktreePath ?? featureSettings.worktree_path ?? projectPath ?? cwd);
  const worktreeStatus =
    session.worktreeStatus && session.worktreeStatus !== "idle"
      ? session.worktreeStatus
      : statusFromFeatureSettings(featureSettings);
  const worktreeBranch = recordedOrLiveBranch ?? null;
  const handleRetryWorktreeSetup = useCallback(
    (): void => retryWorktreeSetup(sessionId),
    [retryWorktreeSetup, sessionId],
  );
  return useMemo<SessionFeatureData>(
    () => ({
      projectPath: projectPath ?? cwd,
      projectName,
      worktreePath,
      gitBranch,
      git,
      defaultBranch: git.branch,
      needsFolderChoice: pendingWorktree && git.hasGit === true && !git.branch,
      featureSettings,
      session,
      effectiveCwd,
      worktreeStatus,
      worktreeBranch,
      requestSlashCommands,
      handleRetryWorktreeSetup,
    }),
    [
      cwd,
      pendingWorktree,
      git,
      effectiveCwd,
      featureSettings,
      gitBranch,
      handleRetryWorktreeSetup,
      projectName,
      projectPath,
      requestSlashCommands,
      session,
      worktreeBranch,
      worktreePath,
      worktreeStatus,
    ],
  );
}

function statusFromFeatureSettings(settings: Record<string, string>): WorktreeStatus {
  const raw = settings.worktree_setup_step;
  if (raw === "ready") return "ready";
  if (raw === "setup_running" || raw === "setup") return "setup_running";
  if (raw === "setup_error" || raw === "error") return "setup_error";
  if (raw === "created") return "created";
  if (raw === "creating" || raw === "naming" || raw === "named") {
    return "creating";
  }
  return settings.worktree_path || settings.worktree_branch ? "ready" : "idle";
}

interface WsSessionEffectsArgs {
  sessionId: string;
  cwd: string;
  featureId: number;
  data: ReturnType<typeof useSessionFeatureData>;
  controls: SessionControls;
  refs: ReturnType<typeof useSessionRefs>;
  focusedTabId: string;
  hotkeysEnabled: boolean;
  autoFocusPrompt: boolean;
  autoInitSession: boolean;
}

function useSessionInitialization({
  sessionId,
  cwd,
  featureId,
  data,
  controls,
  autoInitSession,
}: WsSessionEffectsArgs): void {
  const { initSession, isConnected } = controls.ws;
  const serverSessionId = data.session.serverSessionId;
  const pendingPermissionMode = data.session.pendingInitPermissionMode;
  const persistedLoaded = data.session.persistedLoaded ?? false;
  // Embedded cards skip init on mount, but a prompt sent from one is only
  // queued until `session.initialized` — so init on demand (issue #251). The
  // in-flight guard also lets a refused or socket-dropped init be retried by
  // the next queued prompt instead of looping on mount.
  const needsOnDemandInit = data.session.hasQueuedPrompts && data.session.initRequestId === null;
  useEffect(() => {
    if (!isConnected || serverSessionId !== "" || !persistedLoaded) return;
    const initOnMount = autoInitSession && controls.initializedRef.current !== sessionId;
    if (!initOnMount && !needsOnDemandInit) return;
    // A card and the full view can share this session; read the live entry so
    // two effects in one commit don't both send an init.
    const latest = useWsSessionStore.getState().sessions[sessionId];
    if (latest?.initRequestId) return;
    controls.initializedRef.current = sessionId;
    // No provider/model/effort: the frontend resolvers return catalog
    // fallbacks until the selection query settles. The backend treats any
    // pair we send as pinned, so it must resolve this one itself — it reads
    // the persisted session row and settings, with the live catalog we do
    // not have here.
    initSession({
      cwd: data.effectiveCwd || cwd,
      featureId,
      permissionMode:
        (latest ? latest.pendingInitPermissionMode : pendingPermissionMode) ?? undefined,
    });
  }, [
    autoInitSession,
    controls.initializedRef,
    cwd,
    data.effectiveCwd,
    featureId,
    initSession,
    isConnected,
    needsOnDemandInit,
    pendingPermissionMode,
    persistedLoaded,
    serverSessionId,
    sessionId,
  ]);
}

/**
 * Showing a workspace again (`WorkspacePool`) gives focus back to the tab it
 * shows, the way a requested tab is focused (`useRequestedTabFocus`): the
 * prompt, the terminal or the editor. Only on a hidden → shown transition: on
 * mount the tabs focus themselves.
 */
function useFocusWhenShown({
  refs,
  focusedTabId,
  hotkeysEnabled,
  autoFocusPrompt,
}: WsSessionEffectsArgs): void {
  const activity = useWorkspaceActivity();
  const latest = useRef({ focusedTabId, autoFocusPrompt });
  useLayoutEffect(() => {
    latest.current = { focusedTabId, autoFocusPrompt };
  }, [autoFocusPrompt, focusedTabId]);
  useEffect(() => {
    if (!hotkeysEnabled) return undefined;
    let frame = 0;
    const unsubscribe = activity.subscribe(() => {
      cancelAnimationFrame(frame);
      if (!activity.isActive()) return;
      // A frame later, when the tab this switch asked for (`WorkspacePool`) is
      // the focused one.
      frame = requestAnimationFrame(() => {
        const { focusedTabId: tab, autoFocusPrompt: promptAllowed } = latest.current;
        if (tab === "agent" && promptAllowed) refs.agent.current?.focusPromptBar();
        else if (tab === "terminal") refs.terminal.current?.activate();
        else if (tab === "editor") refs.editor.current?.focusActiveEditor();
      });
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [activity, hotkeysEnabled, refs.agent, refs.editor, refs.terminal]);
}

export function useWsSessionEffects(args: WsSessionEffectsArgs): void {
  const { sessionId, data, controls, refs, focusedTabId, hotkeysEnabled, autoFocusPrompt } = args;
  const serverSessionId = data.session.serverSessionId;
  useAgentLetterFocus({
    enabled: hotkeysEnabled && focusedTabId === "agent",
    onFocus: () => refs.agent.current?.focusActiveInput(),
  });
  useSessionInitialization(args);
  // A workspace kept mounted but hidden (see `WorkspacePool`) leaves focus
  // alone; `useFocusWhenShown` takes it back each time it is shown again.
  const activity = useWorkspaceActivity();
  useEffect(() => {
    if (!autoFocusPrompt || !hotkeysEnabled || focusedTabId !== "agent") return undefined;
    if (!activity.isActive()) return undefined;
    // Now, in the task that mounted it: a key typed while that task ran is
    // handled right after it, before any frame, and must reach the prompt.
    // Once more a frame later, for a prompt whose editor was not attached yet.
    refs.agent.current?.focusPromptBar();
    const frame = requestAnimationFrame(() => refs.agent.current?.focusPromptBar());
    return () => cancelAnimationFrame(frame);
  }, [activity, autoFocusPrompt, focusedTabId, hotkeysEnabled, refs.agent, sessionId]);
  useFocusWhenShown(args);
  useEffect(() => {
    const handler = (): void => {
      // `autoFocusPrompt` is false on phones, so notification-driven focus
      // won't pop the keyboard there either.
      if (autoFocusPrompt && hotkeysEnabled && activity.isActive()) {
        refs.agent.current?.focusPromptBar();
      }
    };
    window.addEventListener("cadencr:focus-prompt", handler);
    return () => window.removeEventListener("cadencr:focus-prompt", handler);
  }, [activity, autoFocusPrompt, hotkeysEnabled, refs.agent]);
  useEffect(() => {
    if (!hotkeysEnabled) return;
    if (serverSessionId && data.effectiveCwd) {
      data.requestSlashCommands(
        sessionId,
        data.effectiveCwd,
        controls.activeProviderId,
        controls.supportsProfiles ? controls.claudeProfile.promptProfile : undefined,
      );
    }
  }, [
    controls.activeProviderId,
    controls.claudeProfile.promptProfile,
    controls.supportsProfiles,
    data.effectiveCwd,
    data.requestSlashCommands,
    hotkeysEnabled,
    serverSessionId,
    sessionId,
  ]);
}

export function useWsSessionShortcuts(args: {
  controls: SessionControls;
  hotkeysEnabled: boolean;
}): void {
  const { controls, hotkeysEnabled } = args;
  useScopedShortcut(
    "agent-thinking",
    (e) => {
      const active = document.activeElement;
      const promptBar =
        active instanceof HTMLElement ? active.closest("[data-agent-prompt-bar='true']") : null;
      if (!promptBar || focusInSkillWizard(promptBar)) return;
      if (controls.supportedThinkingEfforts.length === 0) return;
      e.preventDefault();
      const next = nextThinkingEffort(
        controls.supportedThinkingEfforts,
        controls.ws.currentThinkingEffort,
      );
      // Same path as the composer's effort control (Codex: runtime override).
      if (next) applyThinkingEffort(controls, next);
    },
    "agent",
    { enabled: hotkeysEnabled },
  );
}
