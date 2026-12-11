import { useUiTranslation } from "@/lib/i18n/ui";
import { useSetting } from "@/hooks/useSetting";
import {
  AGENT_STICKY_PROMPT_SETTING_KEY,
  parseAgentMessageNavigator,
} from "@/lib/agent-message-navigator";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/**
 * Settings → Appearance → Agent transcript row toggling the sticky prompt: while
 * a reply is read past its message, a one-line reminder of that message at
 * the top of the transcript. Defaults to on.
 */
export function AgentStickyPromptSetting(): React.JSX.Element {
  const { t } = useUiTranslation();
  const setting = useSetting(AGENT_STICKY_PROMPT_SETTING_KEY);

  return (
    <SettingsSwitchRow
      divided
      label={t("appearance.transcript.stickyPrompt", "Sticky prompt")}
      description={t(
        "appearance.transcript.stickyPromptDescription",
        "While you read a long reply, recall the message it answers at the top of the transcript. Click or tap it to scroll back to the message.",
      )}
      checked={parseAgentMessageNavigator(setting.value)}
      onCheckedChange={(next) => setting.setValue(next ? "true" : "false")}
      disabled={setting.isLoading}
      saving={setting.isSaving}
    />
  );
}
