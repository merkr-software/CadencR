import { useUiTranslation } from "@/lib/i18n/ui";
import { useSetting } from "@/hooks/useSetting";
import { ROOT_PANE_CARD_SETTING } from "@/hooks/useRootPaneCard";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/**
 * Settings → Appearance → Layout row: whether the main pane of a split is drawn
 * as a card like the panes beside it. Off by default: it stays the page itself.
 */
export function RootPaneCardSetting({ divided }: { divided?: boolean }): React.JSX.Element {
  const { t } = useUiTranslation();
  const setting = useSetting(ROOT_PANE_CARD_SETTING);
  return (
    <SettingsSwitchRow
      label={t("appearance.layout.rootPaneCard.label", "Show the main pane as a card in splits")}
      description={t(
        "appearance.layout.rootPaneCard.description",
        "Gives the main pane the same frame as the split panes beside it. When off, only the split panes are framed.",
      )}
      checked={setting.value === "true"}
      onCheckedChange={(next) => void setting.setValue(next ? "true" : "false")}
      disabled={setting.isLoading}
      saving={setting.isSaving}
      divided={divided}
    />
  );
}
