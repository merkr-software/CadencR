import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { getListProjectsQueryKey, type CloneJob, type Project } from "@/api/generated";
import { useAssignProjectColor } from "@/hooks/useAddProjectAtPath";
import { translateUi } from "@/lib/i18n/ui";

interface CloneFlowOptions {
  /** Show the project in the sidebar. */
  reveal: (projectId: number) => void;
  /** Offer the new-project setup, as adding a folder does. */
  onboard: (project: { id: number; name: string }) => void;
}

/**
 * The sidebar's "Clone from a URL" flow: whether the dialog is open, and what
 * happens once the clone finishes. A clone gets a palette color like an added
 * folder; a project that was already here is only revealed.
 */
export function useCloneProjectFlow({ reveal, onboard }: CloneFlowOptions) {
  const queryClient = useQueryClient();
  const assignColor = useAssignProjectColor();
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const onCloned = useCallback(
    async (project: Project, job: CloneJob) => {
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      setOpen(false);
      reveal(project.id);
      if (job.outcome === "already_present") {
        toast.success(
          translateUi("project.clone.alreadyPresent", "{{name}} is already a project here", {
            name: project.name,
          }),
        );
        return;
      }
      await assignColor(project);
      onboard({ id: project.id, name: project.name });
    },
    [assignColor, onboard, queryClient, reveal],
  );
  return useMemo(() => ({ open, show, close, onCloned }), [close, onCloned, open, show]);
}
