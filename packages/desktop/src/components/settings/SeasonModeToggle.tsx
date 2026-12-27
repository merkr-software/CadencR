import { useUiTranslation } from "@/lib/i18n/ui";
import { useSeasonEvent, type SeasonEvent } from "@/lib/season/season-events";
import { useSeasonMode } from "@/lib/season/season-setting";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

interface SeasonModeToggleProps {
  divided?: boolean;
}

/**
 * Settings → Appearance row for season mode, shown only during an event (see
 * `season-events.ts`). The mode is a pure overlay, so it composes with every
 * theme.
 */
export function SeasonModeToggle(props: SeasonModeToggleProps): React.JSX.Element | null {
  const event = useSeasonEvent();
  return event && <SeasonModeRow {...props} event={event} />;
}

function SeasonModeRow({
  event,
  divided,
}: SeasonModeToggleProps & { event: SeasonEvent }): React.JSX.Element {
  const { t } = useUiTranslation();
  const { enabled, setEnabled, isLoading, isSaving } = useSeasonMode();

  return (
    <SettingsSwitchRow
      icon={<event.icon className="size-4" />}
      iconTint="cyan"
      label={t("settings.nav.appearance.entries.season-mode.label", "Season mode")}
      description={event.copy(t).description}
      checked={enabled}
      onCheckedChange={setEnabled}
      disabled={isLoading}
      saving={isSaving}
      divided={divided}
    />
  );
}
