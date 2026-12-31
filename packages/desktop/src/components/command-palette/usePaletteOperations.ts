import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@/lib/toast";
import {
  useSetProjectSetting,
  useUpdateFeaturePinned,
  useUpdateFeatureStatus,
  type MessageSearchHit,
} from "@/api/generated";
import { useEditorFileNavigator } from "@/hooks/useOpenEditorFile";
import { useAddProjectAtPath } from "@/hooks/useAddProjectAtPath";
import { SETTINGS_ANCHORS } from "@/components/settings/settings-anchor-ids";
import { apiErrorMessage, toastError } from "@/lib/api-errors";
import { createProvisional } from "@/lib/provisional/queries";
import { navigateToConversation } from "@/lib/conversation-route";
import { installCliCommand } from "@/lib/cli/cli-install";
import { DEFAULT_WORKTREE_MODE_KEY, type DefaultWorktreeMode } from "@/lib/default-worktree-mode";
import { desktopBridge } from "@/lib/desktop-bridge";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { invalidateByUrlPrefix } from "@/lib/queryClient";
import { requestConversationFind } from "@/stores/conversation-find-request-store";
import { activateFeatureTab } from "@/stores/feature-layout-store";
import { lookupFeature } from "@/stores/session-status-handlers";

/** How a new conversation gets its working copy. */
export type WorktreePick = { mode: "new" } | { mode: "skip" } | { mode: "reuse"; branch: string };

interface CreateConversationOptions {
  projectId: number;
  /** Omitted: the project's usual setting, like ⌘⇧N. */
  worktree?: WorktreePick;
  /** The project's current default, to remember a different new/skip pick. */
  projectDefault?: DefaultWorktreeMode;
}

export interface PaletteOperations {
  openConversation: (projectId: number, featureId: number) => void;
  createConversation: (options: CreateConversationOptions) => Promise<void>;
  addProject: () => Promise<void>;
  /** Puts the `cadencr` command on PATH, or says why it can't. */
  installCli: () => Promise<void>;
  setPinned: (featureId: number, pinned: boolean) => void;
  restore: (featureId: number) => void;
  /** Opens `path` in the open conversation's editor using its selected editor. */
  openFile: (featureId: number, path: string) => void;
  openMessage: (hit: MessageSearchHit, query: string) => void;
}

/** Open through the conversation's selected editor, including cold surfaces. */
function useOpenFile(): PaletteOperations["openFile"] {
  const navigate = useEditorFileNavigator();
  return useCallback((featureId, path) => navigate(featureId, { path }), [navigate]);
}

function usePaletteFeatureMutations(refresh: (projectId?: number) => void) {
  const refreshFeature = (_data: unknown, variables: { id: number }) =>
    refresh(lookupFeature(variables.id)?.project_id);
  const { mutate: updatePinned } = useUpdateFeaturePinned({
    mutation: {
      onSuccess: refreshFeature,
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi("palette.operations.pinError", "Couldn't update the pin"),
          ),
          { scope: { featureId: variables.id } },
        ),
    },
  });
  const { mutate: updateStatus } = useUpdateFeatureStatus({
    mutation: {
      onSuccess: refreshFeature,
      onError: (error, variables) =>
        toast.error(
          apiErrorMessage(
            error,
            translateUi("palette.operations.restoreError", "Couldn't restore the conversation"),
          ),
          { scope: { featureId: variables.id } },
        ),
    },
  });
  return { updatePinned, updateStatus };
}

function useAddProject(): PaletteOperations["addProject"] {
  const addProjectAtPath = useAddProjectAtPath();
  return useCallback(async () => {
    try {
      const folder = await desktopBridge.pickDirectory();
      if (!folder) return;
      const project = await addProjectAtPath(folder);
      toast.success(translateUi("palette.operations.projectAdded", "Project added"), {
        scope: { projectId: project.id },
      });
    } catch (error) {
      toastError(error, translateUi("project.tree.addFailed", "Couldn't add the project"));
    }
  }, [addProjectAtPath]);
}

/** What the palette does to the app; every failure ends in a toast. */
export function usePaletteOperations(_activeFeatureId: number | null): PaletteOperations {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const refresh = useCallback(
    (projectId?: number) => {
      void invalidateFeatureLists(queryClient, projectId);
      void invalidateByUrlPrefix(queryClient, "/api/search");
    },
    [queryClient],
  );
  const addProject = useAddProject();
  const { mutateAsync: setProjectSetting } = useSetProjectSetting();
  const { updatePinned, updateStatus } = usePaletteFeatureMutations(refresh);
  const openFile = useOpenFile();

  const openConversation = useCallback(
    (projectId: number, featureId: number) =>
      navigateToConversation(navigate, projectId, featureId),
    [navigate],
  );

  const createConversation = useCallback(
    async ({ projectId, worktree, projectDefault }: CreateConversationOptions) => {
      const toastId = toast.loading(
        translateUi("palette.operations.creating", "Creating conversation…"),
        { scope: { projectId } },
      );
      try {
        if (worktree && worktree.mode !== "reuse" && worktree.mode !== projectDefault) {
          await setProjectSetting({
            id: projectId,
            data: { key: DEFAULT_WORKTREE_MODE_KEY, value: worktree.mode },
          });
        }
        const created = await createProvisional(queryClient, {
          project_id: projectId,
          worktree_mode: worktree?.mode,
          reuse_branch: worktree?.mode === "reuse" ? worktree.branch : undefined,
        });
        navigateToConversation(navigate, projectId, created.id, { featureKnown: true });
        toast.dismiss(toastId);
      } catch (error) {
        toast.error(
          apiErrorMessage(
            error,
            translateUi("palette.operations.createError", "Couldn't create the conversation"),
          ),
          { scope: { projectId }, id: toastId },
        );
      }
    },
    [navigate, queryClient, setProjectSetting],
  );

  const installCli = useCallback(
    () =>
      installCliCommand(queryClient, () => {
        void navigate({ to: "/settings", search: { section: SETTINGS_ANCHORS.commandLine } });
      }),
    [navigate, queryClient],
  );

  const openMessage = useCallback(
    (hit: MessageSearchHit, query: string) => {
      activateFeatureTab(hit.feature_id, "agent");
      requestConversationFind(hit.feature_id, query);
      openConversation(hit.project_id, hit.feature_id);
    },
    [openConversation],
  );

  return useMemo(
    () => ({
      openConversation,
      createConversation,
      addProject,
      installCli,
      setPinned: (featureId: number, pinned: boolean) =>
        updatePinned({ id: featureId, data: { pinned } }),
      restore: (featureId: number) => updateStatus({ id: featureId, data: { status: "active" } }),
      openFile,
      openMessage,
    }),
    [
      addProject,
      createConversation,
      installCli,
      openConversation,
      openFile,
      openMessage,
      updatePinned,
      updateStatus,
    ],
  );
}
