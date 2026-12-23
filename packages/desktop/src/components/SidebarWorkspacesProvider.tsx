import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useSetting } from "@/hooks/useSetting";
import { SidebarWorkspacesContext } from "@/hooks/useSidebarWorkspaces";
import { useGlobalShortcutById } from "@/hooks/useShortcut";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import { slideSidebarWorkspace } from "@/lib/sidebar-workspace-transition";
import {
  DEFAULT_SIDEBAR_WORKSPACE_CONFIGURATION,
  DEFAULT_SIDEBAR_WORKSPACE_ID,
  findSidebarWorkspace,
  parseSidebarWorkspaceConfiguration,
  sidebarWorkspaceIdSchema,
  sidebarWorkspaceNeighbors,
  SIDEBAR_WORKSPACES_KEY,
  type SidebarWorkspace,
  type SidebarWorkspaceConfiguration,
  type SidebarWorkspaceDirection,
  type SidebarWorkspacePreferences,
  type SidebarWorkspaceSelectionOptions,
} from "@/lib/sidebar-workspaces";

const ACTIVE_WORKSPACE_STORAGE_KEY = "cadencr.sidebar.activeWorkspace";

function readActiveWorkspaceId(): string {
  try {
    return (
      readLocalJson(ACTIVE_WORKSPACE_STORAGE_KEY, sidebarWorkspaceIdSchema, () =>
        translateUi("sidebar.workspaces.invalidActive", "Reset the selected workspace."),
      ) ?? DEFAULT_SIDEBAR_WORKSPACE_ID
    );
  } catch (error) {
    toast.error(
      apiErrorMessage(
        error,
        translateUi(
          "sidebar.workspaces.readActiveFailed",
          "Could not restore the selected workspace.",
        ),
      ),
    );
    return DEFAULT_SIDEBAR_WORKSPACE_ID;
  }
}

function workspaceReadError(): string {
  return translateUi("sidebar.workspaces.readFailed", "Could not read saved workspaces.");
}

function updateWorkspacePreferences(
  current: SidebarWorkspace,
  existing: SidebarWorkspace,
  preferences: SidebarWorkspacePreferences,
): SidebarWorkspace {
  const modelChanged =
    preferences.defaultModel?.providerId !== existing.defaultModel?.providerId ||
    preferences.defaultModel?.modelId !== existing.defaultModel?.modelId;
  const profileChanged =
    preferences.defaultProfile?.providerId !== existing.defaultProfile?.providerId ||
    preferences.defaultProfile?.profileId !== existing.defaultProfile?.profileId;
  return {
    ...current,
    ...(preferences.name !== existing.name && { name: preferences.name }),
    ...(preferences.icon !== existing.icon && { icon: preferences.icon }),
    ...(modelChanged && { defaultModel: preferences.defaultModel }),
    ...(profileChanged && { defaultProfile: preferences.defaultProfile }),
    ...(preferences.lightThemeId !== existing.lightThemeId && {
      lightThemeId: preferences.lightThemeId,
    }),
    ...(preferences.darkThemeId !== existing.darkThemeId && {
      darkThemeId: preferences.darkThemeId,
    }),
  };
}

interface WorkspaceActivation {
  slide?: ViewTransition;
}

function useSidebarWorkspaceSelection(configuration: SidebarWorkspaceConfiguration) {
  const [activeId, setActiveId] = useState(readActiveWorkspaceId);
  const activeWorkspace = findSidebarWorkspace(configuration, activeId);
  const activation = useRef<WorkspaceActivation>(undefined);

  const activate = useCallback((id: string): void => {
    writeLocalJson(ACTIVE_WORKSPACE_STORAGE_KEY, id, () =>
      translateUi(
        "sidebar.workspaces.rememberFailed",
        "Could not remember the selected workspace.",
      ),
    );
    setActiveId(id);
  }, []);
  const beginActivation = useCallback((): WorkspaceActivation => {
    const previous = activation.current;
    const next = {};
    activation.current = next;
    previous?.slide?.skipTransition();
    return next;
  }, []);
  const setActiveWorkspace = useCallback(
    (id: string, { animate = true, direction }: SidebarWorkspaceSelectionOptions = {}): void => {
      const next = configuration.workspaces.findIndex((workspace) => workspace.id === id);
      if (next < 0) return;
      const request = beginActivation();
      if (id === activeWorkspace.id) return;
      if (!animate) {
        activate(id);
        return;
      }

      const previous = configuration.workspaces.findIndex(
        (workspace) => workspace.id === activeWorkspace.id,
      );
      request.slide = slideSidebarWorkspace(direction ?? (next > previous ? 1 : -1), () => {
        if (request === activation.current) activate(id);
      });
    },
    [activate, activeWorkspace.id, beginActivation, configuration.workspaces],
  );
  const activateNewWorkspace = useCallback(
    (id: string): void => {
      beginActivation();
      activate(id);
    },
    [activate, beginActivation],
  );
  return useMemo(
    () => ({ activeWorkspace, setActiveWorkspace, activateNewWorkspace }),
    [activeWorkspace, setActiveWorkspace, activateNewWorkspace],
  );
}

function useSidebarWorkspaceShortcuts(
  workspaces: readonly SidebarWorkspace[],
  selection: ReturnType<typeof useSidebarWorkspaceSelection>,
  enabled: boolean,
): void {
  const { activeWorkspace, setActiveWorkspace } = selection;
  const neighbors = enabled ? sidebarWorkspaceNeighbors(workspaces, activeWorkspace.id) : undefined;
  const options = { enabled: neighbors !== undefined };
  const switchWorkspace = (event: KeyboardEvent, direction: SidebarWorkspaceDirection) => {
    if (!neighbors) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) setActiveWorkspace(neighbors[direction].id, { direction });
  };
  useGlobalShortcutById(
    "sidebar-workspace-previous",
    (event) => switchWorkspace(event, -1),
    options,
  );
  useGlobalShortcutById("sidebar-workspace-next", (event) => switchWorkspace(event, 1), options);
}

export function SidebarWorkspacesProvider({ children }: { children: ReactNode }) {
  const setting = useSetting(SIDEBAR_WORKSPACES_KEY, { staleTime: Infinity });
  const { setValue } = setting;
  const parsed = useMemo(() => parseSidebarWorkspaceConfiguration(setting.value), [setting.value]);
  const configuration = parsed.value ?? DEFAULT_SIDEBAR_WORKSPACE_CONFIGURATION;
  const error =
    setting.error || parsed.error ? apiErrorMessage(setting.error, workspaceReadError()) : null;
  const isLoading = !setting.isFetched;
  const selection = useSidebarWorkspaceSelection(configuration);
  const { activeWorkspace, setActiveWorkspace, activateNewWorkspace } = selection;
  useSidebarWorkspaceShortcuts(configuration.workspaces, selection, !isLoading && !error);

  const update = useCallback(
    (
      change: (current: SidebarWorkspaceConfiguration) => SidebarWorkspaceConfiguration,
    ): Promise<boolean> =>
      setValue(
        (confirmed) => {
          const stored = parseSidebarWorkspaceConfiguration(confirmed);
          if (confirmed === undefined || stored.error) throw new Error(workspaceReadError());
          const current = stored.value ?? DEFAULT_SIDEBAR_WORKSPACE_CONFIGURATION;
          return JSON.stringify(change(current));
        },
        { compareAndSwap: true },
      ),
    [setValue],
  );
  const saveWorkspace = useCallback(
    async (preferences: SidebarWorkspacePreferences, existing?: SidebarWorkspace) => {
      const id = existing?.id ?? crypto.randomUUID();
      const saved = await update((current) => {
        const workspaces = existing
          ? current.workspaces.map((workspace) =>
              workspace.id === id
                ? updateWorkspacePreferences(workspace, existing, preferences)
                : workspace,
            )
          : [...current.workspaces, { ...preferences, id }];
        return { ...current, workspaces };
      });
      if (saved && !existing) activateNewWorkspace(id);
      return saved;
    },
    [activateNewWorkspace, update],
  );
  const moveProject = useCallback(
    (projectId: number, workspaceId: string) =>
      update((current) => {
        if (!current.workspaces.some((workspace) => workspace.id === workspaceId)) {
          throw new Error(
            translateUi("sidebar.workspaces.unavailable", "This workspace is no longer available."),
          );
        }
        const projectWorkspaceIds = { ...current.projectWorkspaceIds };
        if (workspaceId === DEFAULT_SIDEBAR_WORKSPACE_ID) delete projectWorkspaceIds[projectId];
        else projectWorkspaceIds[projectId] = workspaceId;
        return { ...current, projectWorkspaceIds };
      }),
    [update],
  );

  const value = useMemo(
    () => ({
      ...configuration,
      activeWorkspace,
      error,
      isLoading,
      isSaving: setting.isSaving,
      setActiveWorkspace,
      saveWorkspace,
      moveProject,
    }),
    [
      configuration,
      activeWorkspace,
      error,
      isLoading,
      setting.isSaving,
      setActiveWorkspace,
      saveWorkspace,
      moveProject,
    ],
  );
  return <SidebarWorkspacesContext value={value}>{children}</SidebarWorkspacesContext>;
}
