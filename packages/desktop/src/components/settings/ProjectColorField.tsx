import { useUiTranslation } from "@/lib/i18n/ui";
import { useCallback } from "react";
import { ProjectColorPicker } from "@/components/settings/ProjectColorPicker";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { useSyncedSettingInput } from "@/hooks/useSyncedSettingInput";

/** Project setting key owned by this field. */
export const PROJECT_COLOR_SETTING_KEY = "color" as const;

/**
 * Project accent-color picker with the shared dirty-tracked autosave. Shared by
 * the Project Settings dialog (General page) and the new-project onboarding
 * modal so the two stay in lockstep. Callers own the persistence via `onSave`.
 */
export function ProjectColorField({
  resetKeyPrefix,
  color,
  onSave,
}: {
  /** Scopes the local-input reset key (e.g. the project id) so switching
   *  projects re-seeds from the new remote value. */
  resetKeyPrefix: string;
  color: string | undefined;
  onSave: (key: typeof PROJECT_COLOR_SETTING_KEY, value: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const colorInput = useSyncedSettingInput(color, `${resetKeyPrefix}:color`);

  const commitColor = useCallback(
    (next: string): void => {
      colorInput.setValue(next);
      if (next !== (color ?? "")) onSave(PROJECT_COLOR_SETTING_KEY, next);
    },
    [colorInput, color, onSave],
  );

  return (
    <SettingsGroup
      title={t("project.colorField.projectColor", "Project color")}
      description={t(
        "project.colorField.description",
        "Accent dot used for this project in the sidebar.",
      )}
    >
      <ProjectColorPicker value={colorInput.value} onChange={commitColor} />
    </SettingsGroup>
  );
}
