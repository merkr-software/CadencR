import { useUiTranslation } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import { toast } from "@/lib/toast";
import { useQueryClient } from "@tanstack/react-query";
import { getGetProjectSettingsQueryKey, useSetProjectSetting } from "@/api/generated";
import { useProjectEditorTooling } from "@/lib/lsp/useProjectEditorTooling";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCompactCombo } from "@/lib/shortcuts/format";
import { getRegistryShortcut } from "@/lib/shortcuts/resolve";
import { BrowseLanguageServersButton, LanguageServerSettings } from "./LanguageServerSettings";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./SettingsRow";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

interface ToolingOption {
  value: string;
  label: string;
  description: string;
}

const FORMAT_DOCUMENT_COMBO = formatCompactCombo(
  getRegistryShortcut("editor-format-document").keys,
);

function useFormatterOptions(): readonly ToolingOption[] {
  const { t } = useUiTranslation();
  const combo = FORMAT_DOCUMENT_COMBO;
  return [
    {
      value: "off",
      label: t("project.editorToolingSettings.off", "Off"),
      description: t(
        "project.editorToolingSettings.noFormatterDescription",
        "No formatter — “Format document” ({{combo}}) does nothing.",
        { combo },
      ),
    },
    {
      value: "biome",
      label: "Biome",
      description: t(
        "project.editorToolingSettings.biomeDescription",
        "biome format, via “Format document” ({{combo}}).",
        { combo },
      ),
    },
    {
      value: "oxfmt",
      label: "oxfmt",
      description: t(
        "project.editorToolingSettings.oxfmtDescription",
        "oxc formatter, via “Format document” ({{combo}}).",
        { combo },
      ),
    },
    {
      value: "prettier",
      label: "Prettier",
      description: t(
        "project.editorToolingSettings.prettierDescription",
        "prettier --stdin-filepath, via “Format document” ({{combo}}).",
        { combo },
      ),
    },
  ];
}

/**
 * What the project's editor runs: its formatter and its language servers. Each
 * falls back to the global default (Settings → Editor) when unset on the
 * project; the controls show the effective value. The note under the formatter
 * describes the selected one.
 */
export function ProjectEditorToolingSettings({
  projectId,
  enabled,
}: {
  projectId: number;
  enabled: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const options = useFormatterOptions();
  const queryClient = useQueryClient();
  const tooling = useProjectEditorTooling(enabled ? projectId : undefined);

  const setSetting = useSetProjectSetting({
    mutation: {
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: getGetProjectSettingsQueryKey(projectId),
        });
      },
      onError: (err: Error) => {
        toast.error(err.message, { scope: { projectId } });
      },
    },
  });

  const update = (key: string, value: string): void => {
    setSetting.mutate({ id: projectId, data: { key, value } });
  };

  return (
    <>
      <SettingsGroup title={t("project.editorToolingSettings.formatting", "Formatting")}>
        <ToolingSelect
          label={t("project.editorToolingSettings.formatter", "Formatter")}
          value={tooling.formatter}
          options={options}
          disabled={setSetting.isPending}
          onChange={(next) => update("editor_formatter", next)}
        />
        <SettingsSwitchRow
          label={t("project.editorToolingSettings.formatOnSave", "Format on save")}
          description={t(
            "project.editorToolingSettings.formatOnSaveDescription",
            "Run the configured formatter every time the buffer is saved.",
          )}
          align="center"
          checked={tooling.formatOnSave}
          onCheckedChange={(next) => update("editor_format_on_save", next ? "true" : "false")}
          disabled={setSetting.isPending || tooling.formatter === "off"}
          divided
        />
      </SettingsGroup>
      <SettingsGroup
        title={t("workspace.editor.editorPage.languageServers", "Language servers")}
        description={t(
          "workspace.editor.languageServers.installServersInTheMarketplaceThenChoose",
          "Install servers in the marketplace, then choose a primary server and optional linters for each language.",
        )}
        action={<BrowseLanguageServersButton />}
      >
        {enabled && <LanguageServerSettings projectId={projectId} />}
      </SettingsGroup>
    </>
  );
}

function ToolingSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly ToolingOption[];
  disabled: boolean;
  onChange: (next: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const selected = options.find((option) => option.value === value);
  // Settings are hand-editable JSON, so the persisted value can be something we
  // don't ship an option for. Surface it as its own entry instead of rendering
  // an empty trigger the user can only fix by overwriting it blind.
  const items = selected
    ? options
    : [
        ...options,
        {
          value,
          label: value,
          description: t(
            "project.editorToolingSettings.unknownValue",
            "Not a value Cadencr recognizes.",
          ),
        },
      ];
  return (
    <SettingsRow
      label={label}
      description={selected?.description ?? items.at(-1)?.description}
      control={
        <Select value={value} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger size="sm" className="w-56" aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {items.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}
