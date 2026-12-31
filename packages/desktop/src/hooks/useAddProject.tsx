import { useCallback, useMemo, useState, type ReactElement } from "react";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { lazyChunk } from "@/components/lazy/lazy-chunk";
import { useAddProjectAtPath } from "@/hooks/useAddProjectAtPath";
import { useCloneProjectFlow } from "@/hooks/useCloneProjectFlow";
import { toastError } from "@/lib/api-errors";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import { useUiTranslation } from "@/lib/i18n/ui";

const CloneProjectDialog = lazyChunk(() =>
  import("@/components/CloneProjectDialog").then((module) => module.CloneProjectDialog),
);

interface AddProject {
  add: () => void;
  isAdding: boolean;
  /** The clone dialog, while it is open: render it where the action is. */
  dialog: ReactElement | null;
}

const NO_ONBOARDING = (): void => {};

/**
 * Adds a project from a new conversation, then hands it over: a folder of this
 * computer, or a repository cloned on the machine a browser is connected to.
 */
export function useAddProject(onAdded: (projectId: number) => void): AddProject {
  const { t } = useUiTranslation();
  const addAtPath = useAddProjectAtPath();
  const [isAdding, setAdding] = useState(false);
  const clone = useCloneProjectFlow({ reveal: onAdded, onboard: NO_ONBOARDING });
  const { show, close, onCloned, open } = clone;
  const add = useCallback(() => {
    if (!isDesktopShell()) return show();
    setAdding(true);
    void (async () => {
      try {
        const folder = await desktopBridge.pickDirectory();
        if (folder) onAdded((await addAtPath(folder)).id);
      } catch (error) {
        toastError(error, t("project.tree.addFailed", "Couldn't add the project"));
      } finally {
        setAdding(false);
      }
    })();
  }, [addAtPath, onAdded, show, t]);
  const label = t("lazy.labels.cloneProject", "clone from a URL");
  return useMemo(
    () => ({
      add,
      isAdding,
      dialog: open ? (
        <LazyBoundary label={label} variant="overlay" onDismiss={close}>
          <CloneProjectDialog onClose={close} onCloned={onCloned} />
        </LazyBoundary>
      ) : null,
    }),
    [add, close, isAdding, label, onCloned, open],
  );
}
