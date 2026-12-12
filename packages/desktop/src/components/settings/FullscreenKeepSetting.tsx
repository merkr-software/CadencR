import { useUiTranslation } from "@/lib/i18n/ui";
import { useSetting } from "@/hooks/useSetting";
import { FULLSCREEN_KEEP_ON_SWITCH_SETTING } from "@/hooks/useFullscreenConversationScope";
import { useShortcutLabel } from "@/hooks/useShortcutLabel";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/**
 * Settings → Appearance → Layout row: whether fullscreen mode (sidebar folded,
 * splits off) stays on when another conversation opens. Off by default, so a
 * switch brings the sidebar and the new conversation's panes back.
 */
export function FullscreenKeepSetting(): React.JSX.Element {
  const { t } = useUiTranslation();
  const setting = useSetting(FULLSCREEN_KEEP_ON_SWITCH_SETTING);
  const shortcut = useShortcutLabel("layout-fullscreen");
  return (
    <SettingsSwitchRow
      label={t("appearance.layout.fullscreenKeep.label", "Keep fullscreen across conversations")}
      description={t(
        "appearance.layout.fullscreenKeep.description",
        "Fullscreen ({{shortcut}}) folds the sidebar and shows only the current tab. When off, opening another conversation leaves fullscreen.",
        { shortcut },
      )}
      checked={setting.value === "true"}
      onCheckedChange={(next) => void setting.setValue(next ? "true" : "false")}
      disabled={setting.isLoading}
      saving={setting.isSaving}
    />
  );
}
