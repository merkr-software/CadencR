import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { Code2, Copy, Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { SettingsJsonDialogShell } from "./SettingsJsonDialogShell";
import {
  useGetSettingsFile,
  usePutSettingsFile,
  useGetProjectSettingsFile,
  usePutProjectSettingsFile,
  type SettingWarning,
} from "@/api/generated";
import { Button } from "@/components/ui/button";
import { copyToClipboard } from "@/lib/clipboard";
import { invalidateSettingsDerivedQueries } from "@/lib/settingsInvalidation";
import { apiErrorMessage } from "@/lib/api-errors";
import { SettingsBanner, SettingsWarningsBanner } from "./SettingsWarningsBanner";

const SettingsJsonEditorDialog = lazy(() => import("./SettingsJsonEditorDialog"));

/**
 * Suspense fallback shown while the CodeMirror editor chunk loads. Renders the
 * dialog shell immediately with a spinner so clicking "Edit JSON" never leaves
 * the user staring at a frozen screen.
 */
function EditorLoadingDialog({
  title,
  path,
  onOpenChange,
}: {
  title: string;
  path?: string;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <SettingsJsonDialogShell title={title} path={path} onOpenChange={onOpenChange}>
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
        <Loader2
          className="size-5 animate-spin"
          aria-label={t("settings.general.json.loading", "Loading editor")}
        />
      </div>
    </SettingsJsonDialogShell>
  );
}

interface SettingsJsonControlsProps {
  title: string;
  path?: string;
  content?: string;
  warnings: SettingWarning[];
  readError: unknown;
  isLoading: boolean;
  isSaving: boolean;
  onSave: (content: string) => Promise<SettingWarning[]>;
  onSaved: () => void;
}

/** The JSON editor of a settings file, and what opens it. */
function useSettingsJsonEditor({
  title,
  path,
  content,
  readError,
  isLoading,
  isSaving,
  onSave,
  onSaved,
}: SettingsJsonControlsProps): { open: () => void; disabled: boolean; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  return {
    open: () => setOpen(true),
    disabled: isLoading || readError != null || content == null,
    dialog:
      open && content != null ? (
        <Suspense
          fallback={<EditorLoadingDialog title={title} path={path} onOpenChange={setOpen} />}
        >
          <SettingsJsonEditorDialog
            open
            onOpenChange={setOpen}
            title={title}
            path={path}
            initialContent={content}
            isSaving={isSaving}
            onSave={onSave}
            onSaved={onSaved}
          />
        </Suspense>
      ) : null,
  };
}

function copyConfigurationPath(path: string | undefined): void {
  if (!path) return;
  void copyToClipboard(
    path,
    translateUi("settings.general.json.pathCopied", "Configuration path copied"),
  );
}

/** Why the file can't be read, or what is wrong in it. Nothing when it is fine. */
function SettingsJsonProblems({
  title,
  readError,
  warnings,
}: Pick<SettingsJsonControlsProps, "title" | "readError" | "warnings">): React.JSX.Element {
  const { t } = useUiTranslation();
  return readError != null ? (
    <SettingsBanner tone="blocking" role="alert" title={title}>
      <p className="mt-1.5 break-words">
        {apiErrorMessage(
          readError,
          t("onboarding.unreadable.error", "The settings file could not be read."),
        )}
      </p>
    </SettingsBanner>
  ) : (
    <SettingsWarningsBanner warnings={warnings} />
  );
}

/** Presentational "Edit JSON" / "Copy configuration path" row + warnings. */
function SettingsJsonControls(props: SettingsJsonControlsProps): React.JSX.Element {
  const { t } = useUiTranslation();
  const editor = useSettingsJsonEditor(props);
  const { path } = props;
  return (
    <div className="space-y-2.5">
      {/* On a phone the path takes the full width and the buttons go under it. */}
      <div className="flex items-center justify-between gap-2 phone:flex-col phone:items-stretch">
        <div className="min-w-0">
          <div className="text-sm font-medium">
            {t("settings.general.json.file", "Configuration file")}
          </div>
          <p className="truncate text-xs text-muted-foreground phone:break-all phone:whitespace-normal">
            {path ??
              t("settings.general.json.description", "Edit these settings directly as JSON.")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 phone:[&>*]:min-h-11 phone:[&>*]:flex-1">
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={editor.disabled}
            onClick={editor.open}
          >
            <Code2 className="size-3.5" />
            {t("settings.general.json.edit", "Edit JSON")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={!path}
            onClick={() => copyConfigurationPath(path)}
          >
            <Copy className="size-3.5" />
            {t("settings.general.json.copyPath", "Copy path")}
          </Button>
        </div>
      </div>
      <SettingsJsonProblems {...props} />
      {editor.dialog}
    </div>
  );
}

/** Global/workspace settings JSON controls. */
export function WorkspaceJsonSettings(): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useGetSettingsFile();
  const put = usePutSettingsFile();
  return (
    <SettingsJsonControls
      title={t("settings.general.json.globalTitle", "Global settings")}
      path={data?.path}
      content={data?.content}
      warnings={data?.warnings ?? []}
      readError={error}
      isLoading={isLoading}
      isSaving={put.isPending}
      onSave={async (content) => (await put.mutateAsync({ data: { content } })).warnings}
      onSaved={() => void invalidateSettingsDerivedQueries(queryClient)}
    />
  );
}

/** A project's settings file. `enabled` gates the fetch (dialog open). */
function useProjectSettingsJson(projectId: number, enabled: boolean): SettingsJsonControlsProps {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useGetProjectSettingsFile(projectId, { query: { enabled } });
  const put = usePutProjectSettingsFile();
  return {
    title: t("settings.general.json.projectTitle", "Project settings"),
    path: data?.path,
    content: data?.content,
    warnings: data?.warnings ?? [],
    readError: error,
    isLoading,
    isSaving: put.isPending,
    onSave: async (content) =>
      (await put.mutateAsync({ id: projectId, data: { content } })).warnings,
    onSaved: () => void invalidateSettingsDerivedQueries(queryClient),
  };
}

/** The way to a project's settings file, at the foot of its settings' rail. */
export function ProjectJsonActions({
  projectId,
  enabled = true,
}: {
  projectId: number;
  enabled?: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const file = useProjectSettingsJson(projectId, enabled);
  const editor = useSettingsJsonEditor(file);
  const copyLabel = t("settings.general.json.copyPath", "Copy path");
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        className="h-8 min-w-0 flex-1 justify-start gap-2.5 px-2.5 text-[13px] font-normal text-muted-foreground phone:h-11"
        disabled={editor.disabled}
        title={file.path}
        onClick={editor.open}
      >
        <Code2 className="size-4" aria-hidden />
        {t("settings.general.json.edit", "Edit JSON")}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground phone:size-11"
        disabled={!file.path}
        aria-label={copyLabel}
        title={copyLabel}
        onClick={() => copyConfigurationPath(file.path)}
      >
        <Copy className="size-3.5" aria-hidden />
      </Button>
      {editor.dialog}
    </div>
  );
}

/** What is wrong with a project's settings file: it concerns every page of its settings. */
export function ProjectJsonProblems({
  projectId,
  enabled = true,
}: {
  projectId: number;
  enabled?: boolean;
}): React.JSX.Element {
  return <SettingsJsonProblems {...useProjectSettingsJson(projectId, enabled)} />;
}
