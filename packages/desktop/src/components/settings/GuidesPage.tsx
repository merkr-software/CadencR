import type { ReactElement } from "react";
import { GuideListItem, GuidePlayButton } from "@/components/guides/GuideListItem";
import { useOpenGuide } from "@/components/guides/useOpenGuide";
import { useIsMobile } from "@/hooks/useIsMobile";
import { GUIDES } from "@/lib/guides/guide-catalog";
import { guidesNewSince, isNovelty } from "@/lib/guides/guide-eligibility";
import { noveltiesSince } from "@/lib/guides/guide-novelty";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import type { Guide } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import { SETTINGS_ANCHORS } from "./settings-anchor-ids";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageSection } from "./SettingsPageSection";
import { ErrorRow } from "./SettingsStateRows";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/** Settings → Guides: whether guides open by themselves, and every one to replay. */
export function GuidesPage(): ReactElement {
  const { t } = useUiTranslation();
  const { enabled, setEnabled, isSaving, seen, baseline, isReady, hasFailed } =
    useGuidePreferences();
  const isPhone = useIsMobile();
  const since = noveltiesSince(baseline);
  const toDiscover = guidesNewSince(GUIDES, since, seen).map(({ id }) => id);
  const opener = useOpenGuide();
  return (
    <SettingsPageSection pageId="guides">
      {hasFailed ? (
        <ErrorRow
          label={t(
            "guides.settings.loadError",
            "Could not load your guide settings. You can still play the guides.",
          )}
        />
      ) : null}
      <SettingsGroup
        id={SETTINGS_ANCHORS.guidesEnabled}
        title={t("guides.settings.automatic.title", "Automatic guides")}
      >
        <SettingsSwitchRow
          label={t("guides.settings.automatic.label", "Show guides")}
          description={t(
            "guides.settings.automatic.description",
            "When you first use something new",
          )}
          checked={enabled}
          onCheckedChange={(next) => void setEnabled(next)}
          disabled={!isReady}
          saving={isSaving}
        />
      </SettingsGroup>
      <SettingsGroup
        id={SETTINGS_ANCHORS.guidesList}
        title={t("guides.settings.list.title", "All guides")}
        description={
          isPhone
            ? t(
                "guides.settings.list.desktopOnly",
                "For now, guides play in the desktop layout only.",
              )
            : undefined
        }
        action={
          !isPhone && toDiscover.length > 1 ? (
            <GuidePlayButton
              opener={opener}
              id={toDiscover[0]}
              tour={toDiscover}
              label={t("guides.tour.start", "Discover what's new")}
            />
          ) : undefined
        }
      >
        {GUIDES.map((guide, index) => {
          const isSeen = seen.has(guide.id);
          return (
            <GuideListItem
              key={guide.id}
              guide={guide}
              divided={index > 0}
              meta={<GuideFacts guide={guide} isNew={isNovelty(guide, since)} isSeen={isSeen} />}
              action={
                isPhone ? undefined : (
                  <GuidePlayButton
                    opener={opener}
                    id={guide.id}
                    label={
                      isSeen
                        ? t("guides.list.replay", "Replay")
                        : t("guides.list.showMe", "Show me")
                    }
                  />
                )
              }
            />
          );
        })}
      </SettingsGroup>
    </SettingsPageSection>
  );
}

function GuideFacts({
  guide,
  isNew,
  isSeen,
}: {
  guide: Guide;
  isNew: boolean;
  isSeen: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      <span>
        {t("guides.list.stepCount", "{{count}} steps", {
          count: guide.steps.length,
          defaultValue_one: "{{count}} step",
        })}
      </span>
      {isNew ? (
        <span className="font-medium text-primary">
          {t("guides.list.newIn", "New in {{version}}", {
            version: guide.introducedIn.split(".").slice(0, 2).join("."),
          })}
        </span>
      ) : null}
      {isSeen ? <span>{t("guides.list.seen", "Seen")}</span> : null}
    </>
  );
}
