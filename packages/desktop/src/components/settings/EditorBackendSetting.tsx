import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetWorkspaceSettingQueryKey,
  getMigrationStatusRouteQueryKey,
  useGetWorkspaceSetting,
  useMigrateToPluginRoute,
  usePluginTabList,
  useMigrationStatusRoute,
  type PluginTabSummary,
} from "@/api/generated";
import { useSetting, type SettingWriter } from "@/hooks/useSetting";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useVimModeLevel } from "@/hooks/useVimModeLevel";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import { toastError } from "@/lib/api-errors";
import {
  EDITOR_BACKEND_KEY,
  pluginEditorUnavailable,
  resolveEditorId,
} from "@/lib/editors/editor-registry";
import { Skeleton } from "@/components/ui/skeleton";
import { RadioCardGroup, type RadioCardOption } from "./RadioCardGroup";

/** The `editor_backend` value the guarded migration route writes. */
const NEOVIM_PLUGIN_EDITOR_ID = "plugin:neovim";

/**
 * Writes the editor choice. `plugin:neovim` goes through the migration route,
 * the guarded path: it refuses while a built-in Neovim session is still alive,
 * so the switch cannot hide live buffers.
 */
function useEditorBackendWriter(setValue: SettingWriter["setValue"]) {
  const queryClient = useQueryClient();
  const { mutateAsync, isPending: switching } = useMigrateToPluginRoute();
  const select = useCallback(
    async (next: string): Promise<void> => {
      if (next !== NEOVIM_PLUGIN_EDITOR_ID) {
        await setValue(next);
        return;
      }
      try {
        await mutateAsync();
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: getGetWorkspaceSettingQueryKey(EDITOR_BACKEND_KEY),
          }),
          queryClient.invalidateQueries({ queryKey: getMigrationStatusRouteQueryKey() }),
        ]);
      } catch (error) {
        toastError(
          error,
          translateUi(
            "workspace.editor.editorBackend.switchFailed",
            "The editor could not be switched",
          ),
        );
      }
    },
    [mutateAsync, queryClient, setValue],
  );
  return useMemo(() => ({ select, switching }), [select, switching]);
}

interface EditorAvailability {
  plugins: readonly PluginTabSummary[];
  value: string;
  mobile: boolean;
  externalUnavailable: boolean;
  sessionsRunning: number;
}

function pluginEditorOption(
  t: UiTranslator,
  plugin: PluginTabSummary,
  label: string,
  { externalUnavailable, sessionsRunning }: EditorAvailability,
): RadioCardOption<string> {
  const blockedBySessions =
    plugin.id === "neovim" && sessionsRunning > 0
      ? t("workspace.editor.editorBackend.sessionsRunning", {
          count: sessionsRunning,
          defaultValue_one:
            "{{count, number}} full Neovim session still running. Save and quit first.",
          defaultValue_other:
            "{{count, number}} full Neovim sessions still running. Save and quit first.",
        })
      : undefined;
  const unavailable =
    blockedBySessions ??
    pluginEditorUnavailable(plugin) ??
    (externalUnavailable
      ? t(
          "workspace.editor.editorBackend.desktopRequired",
          "Requires the desktop app on a supported computer.",
        )
      : undefined);
  return {
    value: `plugin:${plugin.id}`,
    label,
    description:
      unavailable ??
      t("workspace.editor.editorBackend.providedBy", "Editor provided by {{name}}.", {
        name: plugin.name,
      }),
    disabled: unavailable !== undefined,
  };
}

function editorOptions(
  t: UiTranslator,
  availability: EditorAvailability,
): RadioCardOption<string>[] {
  const { plugins, value, mobile } = availability;
  const options: RadioCardOption<string>[] = [
    {
      value: "codemirror",
      label: "CodeMirror",
      description: t(
        "workspace.editor.editorBackend.codeMirrorDescription",
        "The built-in code editor.",
      ),
    },
    {
      value: "neovim",
      label: t("workspace.editor.editorPage.vimNeovim", "Full Neovim"),
      description: mobile
        ? t("workspace.editor.editorBackend.unavailableOnMobile", "Unavailable on mobile.")
        : t(
            "workspace.editor.editorPage.vimNeovimDescription",
            "A real Neovim instance with your own config, plugins and UI, rendered in the editor panel.",
          ),
      disabled: mobile,
    },
    ...plugins.flatMap((plugin) =>
      plugin.editor ? [pluginEditorOption(t, plugin, plugin.editor.label, availability)] : [],
    ),
  ];
  if (!options.some((option) => option.value === value))
    options.push({
      value,
      label: value,
      description: t(
        "workspace.editor.editorBackend.unavailable",
        "This editor is unavailable. Choose another editor.",
      ),
      disabled: true,
    });
  return options;
}

export function EditorBackendSetting() {
  const { t } = useUiTranslation();
  const setting = useSetting(EDITOR_BACKEND_KEY);
  const read = useGetWorkspaceSetting(EDITOR_BACKEND_KEY);
  const vim = useVimModeLevel();
  const desktop = pluginTabsAvailable();
  const mobile = useIsMobile();
  const plugins = usePluginTabList(undefined, { query: { enabled: desktop } });
  const value = resolveEditorId(setting.value, vim);
  // Guard the plugin:neovim choice behind the same live-session check the
  // migration panel uses, so switching cannot hide running built-in buffers.
  const migration = useMigrationStatusRoute({
    query: { enabled: value === "neovim" && desktop },
  });
  const { select, switching } = useEditorBackendWriter(setting.setValue);
  const options = editorOptions(t, {
    plugins: plugins.data ?? [],
    value,
    mobile,
    externalUnavailable: !desktop || mobile,
    sessionsRunning: migration.data?.sessions_running.length ?? 0,
  });
  if (setting.isLoading)
    return (
      <Skeleton
        aria-label={t("workspace.editor.editorBackend.loadingChoices", "Loading editor choices")}
        className="h-16 w-full"
      />
    );
  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <div className="text-sm font-medium">
          {t("workspace.editor.editorBackend.title", "Editor")}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "workspace.editor.editorBackend.description",
            "Open files with the built-in editor or an enabled editor plugin.",
          )}
        </p>
      </div>
      {plugins.isLoading && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("workspace.editor.editorBackend.loadingPlugins", "Loading editor plugins…")}
        </p>
      )}
      {plugins.isError && (
        <p role="alert" className="text-xs text-destructive">
          {t("workspace.editor.editorBackend.pluginsFailed", "Editor plugins could not be loaded.")}
        </p>
      )}
      {read.isError && (
        <p role="alert" className="text-xs text-destructive">
          {t(
            "workspace.editor.editorBackend.choiceFailed",
            "The editor choice could not be loaded.",
          )}
        </p>
      )}
      {(setting.isSaving || switching) && (
        <p role="status" className="text-xs text-muted-foreground">
          {switching
            ? t("workspace.editor.editorBackend.switching", "Switching to the Neovim plugin…")
            : t("workspace.editor.editorBackend.saving", "Saving editor choice…")}
        </p>
      )}
      <RadioCardGroup
        ariaLabel={t("settings.nav.editor.entries.editor-backend.label", "Editor backend")}
        value={value}
        options={options}
        onChange={(next) => void select(next)}
        disabled={setting.isSaving || switching}
      />
    </div>
  );
}
