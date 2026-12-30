import { useUiTranslation } from "@/lib/i18n/ui";
import { useSetting } from "@/hooks/useSetting";
import {
  parsePromptSuggestions,
  PROMPT_SUGGESTIONS_SETTING_KEY,
} from "../composer/usePromptSuggestion";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/** Settings → Agents row turning on the suggested next message. Defaults to off. */
export function PromptSuggestionsSetting(): React.JSX.Element {
  const { t } = useUiTranslation();
  const setting = useSetting(PROMPT_SUGGESTIONS_SETTING_KEY);
  return (
    <SettingsSwitchRow
      label={t("settings.agents.suggestions.label", "Suggest the next message")}
      description={t(
        "settings.agents.suggestions.description",
        "When an agent finishes a turn, show the message it suggests you send next in the empty composer. Each suggestion is an extra request that counts toward your plan's limits. A running agent takes the change from your next message.",
      )}
      checked={parsePromptSuggestions(setting.value)}
      onCheckedChange={(next) => setting.setValue(next ? "true" : "false")}
      disabled={setting.isLoading}
      saving={setting.isSaving}
    />
  );
}
