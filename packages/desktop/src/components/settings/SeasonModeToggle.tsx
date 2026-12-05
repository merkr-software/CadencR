import { Snowflake } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useSeasonMode } from "@/lib/season/season-setting";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/**
 * Settings → Appearance row for the holiday season mode. The mode is a pure
 * overlay (snow canvas + garlands), so it composes with every theme. Falling
 * snow follows the global animations preference; when animations are off only
 * the static garland shows.
 */
export function SeasonModeToggle({ divided }: { divided?: boolean }): React.JSX.Element {
  const { t } = useUiTranslation();
  const { enabled, setEnabled, isLoading, isSaving } = useSeasonMode();

  return (
    <SettingsSwitchRow
      icon={<Snowflake className="size-4" />}
      iconTint="cyan"
      label={t("appearance.season.label", "Season mode (holiday snow)")}
      description={t(
        "appearance.season.description",
        "Falling snow settles on conversation boxes, code blocks, tabs and the prompt box, under a pine garland and a string of lights. Works on top of any theme; scrolling hard or moving the window shakes the snow off. Follows the Fluid animations setting.",
      )}
      checked={enabled}
      onCheckedChange={setEnabled}
      disabled={isLoading}
      saving={isSaving}
      divided={divided}
    />
  );
}
