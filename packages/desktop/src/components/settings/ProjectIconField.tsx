import { translateUi, UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, useEffect } from "react";
import { toast } from "@/lib/toast";
import { FolderOpen, RefreshCw } from "lucide-react";
import { useScanProjectIcons } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { ProjectIconCandidateGrid } from "@/components/settings/ProjectIconCandidateGrid";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import { apiErrorMessage } from "@/lib/api-errors";
import { PROJECT_ICON_SETTING_KEY } from "@/lib/project-icon";

/** What the scan has to say when it adds no tile to the grid. */
function ProjectIconScanNote({
  empty,
  error,
  scanning,
}: {
  empty: boolean;
  error: unknown;
  scanning: boolean;
}): React.JSX.Element | null {
  const { t } = useUiTranslation();
  if (scanning) {
    return (
      <p role="status" className="sr-only">
        {t("project.iconField.scanningRepositoryForLogos", "Scanning repository for logos…")}
      </p>
    );
  }
  if (!error && !empty) return null;
  return (
    <p role={error ? "alert" : undefined} className="text-xs text-muted-foreground">
      {error
        ? t(
            "project.iconField.scanErrorHint",
            "The scan failed — check that this project is a git repository.",
          )
        : t(
            "project.iconField.noCandidates",
            "No logo files found in this repository. Pick one manually instead.",
          )}
    </p>
  );
}

function useProjectIconScanError(error: unknown, projectId: number): void {
  useEffect(() => {
    if (!error) return;
    toast.error(
      apiErrorMessage(
        error,
        translateUi("project.iconField.scanFailed", "Could not scan this project for logos"),
      ),
      { scope: { projectId }, id: `project-icon-scan:${projectId}` },
    );
  }, [error, projectId]);
}

function usePickProjectIcon(
  onSave: (key: typeof PROJECT_ICON_SETTING_KEY, value: string) => void,
): () => Promise<void> {
  return useCallback(async (): Promise<void> => {
    try {
      const picked = await desktopBridge.pickImageFile();
      if (picked) onSave(PROJECT_ICON_SETTING_KEY, picked);
    } catch (err) {
      toast.error(
        apiErrorMessage(
          err,
          translateUi("project.iconField.pickerFailed", "Could not open the file picker"),
        ),
      );
    }
  }, [onSave]);
}

/**
 * Lets a project show its own logo instead of the accent dot.
 *
 * On mount it scans the repository's git-tracked files for plausible logos and
 * presents them ranked; the scan is re-runnable at any time and the user can
 * always point at a file themselves via the native dialog. Shared by the
 * Project Settings dialog and the new-project onboarding modal, so both stay in
 * lockstep — the caller owns the persistence.
 */
export function ProjectIconField({
  projectId,
  hasGit,
  iconPath,
  onSave,
}: {
  projectId: number;
  hasGit: boolean;
  iconPath: string | undefined;
  onSave: (key: typeof PROJECT_ICON_SETTING_KEY, value: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const selectedPath = iconPath ?? "";

  const {
    data: candidates,
    isFetching,
    error,
    refetch,
  } = useScanProjectIcons(projectId, {
    query: { enabled: hasGit, staleTime: Infinity, refetchOnWindowFocus: false, retry: false },
  });

  useProjectIconScanError(hasGit ? error : null, projectId);

  const handlePickFile = usePickProjectIcon(onSave);

  const selectIcon = useCallback(
    (path: string): void => {
      if (path !== selectedPath) onSave(PROJECT_ICON_SETTING_KEY, path);
    },
    [onSave, selectedPath],
  );

  return (
    <SettingsGroup
      title={t("project.iconField.projectIcon", "Project icon")}
      description={
        hasGit
          ? t(
              "project.iconField.description",
              "Show a logo from this repository instead of the color dot.",
            )
          : undefined
      }
      action={
        <ProjectIconActions
          scan={hasGit ? () => void refetch() : undefined}
          scanned={candidates !== undefined}
          scanning={isFetching}
          onPickFile={() => void handlePickFile()}
        />
      }
    >
      <div className="flex flex-col gap-3 p-3">
        <ProjectIconCandidateGrid
          projectId={projectId}
          candidates={(hasGit ? candidates : undefined) ?? []}
          scanning={hasGit && isFetching}
          selectedPath={selectedPath}
          onSelect={selectIcon}
        />
        {hasGit ? (
          <div className="px-2 empty:hidden">
            <ProjectIconScanNote
              empty={candidates?.length === 0}
              error={error}
              scanning={isFetching}
            />
          </div>
        ) : null}
        {selectedPath ? (
          <p className="truncate px-2 text-xs text-muted-foreground" title={selectedPath}>
            <UiTrans
              i18nKey="project.iconField.usingPath"
              defaults="Using <path>{{path}}</path>"
              components={{ path: <span className="font-mono" /> }}
              values={{ path: selectedPath }}
            />
          </p>
        ) : null}
      </div>
    </SettingsGroup>
  );
}

function ProjectIconActions({
  scan,
  scanned,
  scanning,
  onPickFile,
}: {
  /** Absent for a folder without Git: the scan reads tracked files. */
  scan: (() => void) | undefined;
  scanned: boolean;
  scanning: boolean;
  onPickFile: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="flex items-center gap-2 phone:[&>*]:min-h-11">
      {scan ? (
        <Button variant="ghost" size="sm" onClick={scan} disabled={scanning}>
          <RefreshCw className={scanning ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden />
          {scanned
            ? t("project.iconField.rescan", "Rescan")
            : t("project.iconField.scanForLogos", "Scan for logos")}
        </Button>
      ) : null}
      {isDesktopShell() ? (
        <Button variant="outline" size="sm" onClick={onPickFile}>
          <FolderOpen className="size-3.5" aria-hidden />
          {t("project.iconField.chooseFile", "Choose file…")}
        </Button>
      ) : null}
    </div>
  );
}
