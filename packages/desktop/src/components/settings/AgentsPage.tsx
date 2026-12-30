import { useUiTranslation } from "@/lib/i18n/ui";
import { ModelSelector } from "@/components/ModelSelector";
import { AutoNamePromptSetting } from "./AutoNamePromptSetting";
import { PromptSuggestionsSetting } from "./PromptSuggestionsSetting";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageSection } from "./SettingsPageSection";
import { SettingsSubsection } from "./SettingsSubsection";
import { SETTINGS_ANCHORS } from "./settings-anchor-ids";

const AUTO_NAME_ONLY = ["auto_name"] as const;

/**
 * Settings → Agents: what applies to every agent whichever provider runs it.
 * Provider-specific options live on the Providers page; how a transcript reads
 * is an Appearance setting.
 */
export function AgentsPage(): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <SettingsPageSection pageId="agents">
      <SettingsGroup
        id={SETTINGS_ANCHORS.autoNaming}
        title={t("settings.agents.naming.namesAndRequests", "Conversation names and pull requests")}
        description={t(
          "settings.agents.naming.namesAndRequestsDescription",
          "One model titles each new conversation and writes the title and description of your pull requests (PR) and merge requests (MR).",
        )}
      >
        <SettingsSubsection
          title={t("settings.agents.naming.writingModel", "Naming and PR / MR writing model")}
        >
          <ModelSelector level="global" agentTypes={AUTO_NAME_ONLY} />
        </SettingsSubsection>
        <AutoNamePromptSetting />
      </SettingsGroup>
      <SettingsGroup
        id={SETTINGS_ANCHORS.promptSuggestions}
        title={t("settings.agents.suggestions.title", "Suggested next message")}
        description={t(
          "settings.agents.suggestions.groupDescription",
          "Offered in the empty composer when the agent is done. Accept it with Tab, or its button on a phone, then edit or send it. Claude and Codex.",
        )}
      >
        <PromptSuggestionsSetting />
      </SettingsGroup>
    </SettingsPageSection>
  );
}
