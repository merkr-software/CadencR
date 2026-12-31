import { useUiTranslation } from "@/lib/i18n/ui";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getGetWorkspaceSettingQueryKey,
  useGetWorkspaceSetting,
  useSetWorkspaceSetting,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { EDITOR_BACKEND_KEY, resolveEditorId } from "@/lib/editors/editor-registry";
import { EDITOR_VIM_MODE_LEVEL_KEY } from "@/lib/vim-mode-level";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

export function VimMotionsSetting() {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const backend = useGetWorkspaceSetting(EDITOR_BACKEND_KEY);
  const vim = useGetWorkspaceSetting(EDITOR_VIM_MODE_LEVEL_KEY);
  const { mutateAsync } = useSetWorkspaceSetting();
  const [saving, setSaving] = useState(false);
  const change = (checked: boolean): void => {
    setSaving(true);
    void (async () => {
      try {
        // Pin the legacy editor first: changing motions must not change its identity.
        if (backend.data?.value == null) {
          const value = resolveEditorId(null, vim.data?.value ?? "0");
          await mutateAsync({ key: EDITOR_BACKEND_KEY, data: { value } });
          client.setQueryData(getGetWorkspaceSettingQueryKey(EDITOR_BACKEND_KEY), { value });
        }
        const value = checked ? "1" : "0";
        await mutateAsync({ key: EDITOR_VIM_MODE_LEVEL_KEY, data: { value } });
        client.setQueryData(getGetWorkspaceSettingQueryKey(EDITOR_VIM_MODE_LEVEL_KEY), { value });
      } catch (error: unknown) {
        toast.error(apiErrorMessage(error, "Vim motions could not be saved"));
      } finally {
        setSaving(false);
      }
    })();
  };
  const loading = backend.isLoading || vim.isLoading;
  return (
    <SettingsSwitchRow
      label={t("workspace.editor.editorPage.vimMotion", "Vim motions")}
      description={
        backend.isError || vim.isError
          ? "Editor settings could not be loaded."
          : loading
            ? "Loading Vim motions…"
            : saving
              ? "Saving Vim motions…"
              : t(
                  "workspace.editor.editorPage.vimMotionDescription",
                  "Use modal editing in CodeMirror, independently of the selected editor.",
                )
      }
      checked={vim.data?.value === "1"}
      disabled={saving || loading || backend.isError || vim.isError}
      onCheckedChange={change}
      divided
    />
  );
}
