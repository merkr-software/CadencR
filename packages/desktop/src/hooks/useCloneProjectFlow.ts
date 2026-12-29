import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getListProjectsQueryKey, type CloneJob } from "@/api/generated";
import { useFinalizeNewProject } from "@/hooks/useAddProjectAtPath";
import { useProjectClone } from "@/hooks/useProjectClone";
import { useActiveSidebarWorkspace } from "@/hooks/useSidebarWorkspaces";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import type { SidebarWorkspace } from "@/lib/sidebar-workspaces";

interface CloneFlowOptions {
  /** Show the project in the sidebar. */
  reveal: (projectId: number) => void;
  /** Offer the new-project setup, as adding a folder does. */
  onboard: (project: { id: number; name: string }) => void;
}

/**
 * The sidebar host owns the job so polling and project setup can finish even
 * if the user closes the dialog during a polling outage.
 */
export function useCloneProjectFlow({ reveal, onboard }: CloneFlowOptions) {
  const queryClient = useQueryClient();
  const finalize = useFinalizeNewProject();
  const activeWorkspace = useActiveSidebarWorkspace();
  const { state, begin, stop, reset, cancelError } = useProjectClone();
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(false);
  const dialogOpen = useRef(false);
  const setDialogOpen = useCallback((visible: boolean) => {
    dialogOpen.current = visible;
    setOpen(visible);
  }, []);
  const show = useCallback(() => setDialogOpen(true), [setDialogOpen]);
  const clear = useCallback(() => {
    setUrl("");
    reset();
  }, [reset]);
  const close = useCallback(() => {
    setDialogOpen(false);
    if (state.kind === "idle" || state.kind === "failed") clear();
  }, [clear, setDialogOpen, state.kind]);
  const changeUrl = useCallback(
    (value: string) => {
      setUrl(value);
      if (state.kind === "failed") reset();
    },
    [reset, state.kind],
  );
  const finish = useCallback(
    async (job: CloneJob, destination: SidebarWorkspace) => {
      const { project } = job;
      const isNew = job.outcome === "cloned" || job.outcome === "registered_existing";
      try {
        if (project && isNew) await finalize(project, destination);
        else await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      } catch (error) {
        toastError(
          error,
          translateUi(
            "project.clone.finalizeFailed",
            "The project was cloned, but setup could not finish.",
          ),
        );
      }
      // A background completion must not interrupt the user with onboarding.
      const presentProject = dialogOpen.current;
      setDialogOpen(false);
      clear();
      if (!project || !presentProject) return;
      reveal(project.id);
      if (isNew) {
        onboard({ id: project.id, name: project.name });
      } else if (job.outcome === "already_present") {
        toast.success(
          translateUi("project.clone.alreadyPresent", "{{name}} is already a project here", {
            name: project.name,
          }),
        );
      }
    },
    [clear, finalize, onboard, queryClient, reveal, setDialogOpen],
  );
  const start = useCallback(() => {
    if (!url.trim()) return;
    begin(url, (job) => void finish(job, activeWorkspace));
  }, [activeWorkspace, begin, finish, url]);

  return useMemo(
    () => ({ open, show, close, state, url, changeUrl, start, stop, cancelError }),
    [cancelError, changeUrl, close, open, show, start, state, stop, url],
  );
}
