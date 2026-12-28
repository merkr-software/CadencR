import { useMemo, useRef, useState, type ReactElement } from "react";
import { GuideListItem, GuidePlayButton } from "@/components/guides/GuideListItem";
import { useOpenGuide, type OpenGuide } from "@/components/guides/useOpenGuide";
import { useIsMobile } from "@/hooks/useIsMobile";
import { GUIDE_GROUPS, GUIDES } from "@/lib/guides/guide-catalog";
import { guidesNewSince, isNovelty } from "@/lib/guides/guide-eligibility";
import { noveltiesSince } from "@/lib/guides/guide-novelty";
import { searchGuides } from "@/lib/guides/guide-search";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import type { Guide } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import { SETTINGS_ANCHORS } from "./settings-anchor-ids";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageSection } from "./SettingsPageSection";
import { SettingsSearchField } from "./SettingsSearchField";
import { ErrorRow } from "./SettingsStateRows";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/** Settings → Guides: whether guides open by themselves, and every one to replay. */
export function GuidesPage(): ReactElement {
  const { t } = useUiTranslation();
  const preferences = useGuidePreferences();
  const { enabled, setEnabled, isSaving, isReady, hasFailed } = preferences;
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
      <AllGuides seen={preferences.seen} since={noveltiesSince(preferences.baseline)} />
    </SettingsPageSection>
  );
}

interface AllGuidesProps {
  seen: ReadonlySet<string>;
  since: string | null;
}

/** Every guide under what it is about, with a filter over what they say. */
function AllGuides({ seen, since }: AllGuidesProps): ReactElement {
  const { t } = useUiTranslation();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const isPhone = useIsMobile();
  const opener = useOpenGuide();
  const toDiscover = guidesNewSince(GUIDES, since, seen).map(({ id }) => id);
  const found = useMemo(() => searchGuides(GUIDES, query, t), [query, t]);
  return (
    <section
      id={SETTINGS_ANCHORS.guidesList}
      aria-label={t("guides.settings.list.title", "All guides")}
      className="scroll-mt-6 space-y-6"
    >
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <SettingsSearchField
              inputRef={inputRef}
              label={t("guides.settings.list.filter", "Find a guide")}
              query={query}
              onQueryChange={setQuery}
            />
          </div>
          {!isPhone && toDiscover.length > 1 ? (
            <GuidePlayButton
              opener={opener}
              id={toDiscover[0]}
              tour={toDiscover}
              label={t("guides.tour.start", "Discover what's new")}
            />
          ) : null}
        </div>
        {isPhone ? (
          <p className="px-1 text-xs text-muted-foreground">
            {t(
              "guides.settings.list.desktopOnly",
              "For now, guides play in the desktop layout only.",
            )}
          </p>
        ) : null}
      </div>
      {GUIDE_GROUPS.map(({ id, label }) => (
        <GuideGroup
          key={id}
          title={label(t)}
          guides={found.filter((guide) => guide.group === id)}
          opener={isPhone ? null : opener}
          seen={seen}
          since={since}
        />
      ))}
      {/* Always there: a status that appears with its text may not be read. */}
      <p role="status" className="px-1 text-sm text-muted-foreground">
        {found.length === 0
          ? t("guides.settings.list.noMatch", "No guide matches “{{query}}”.", { query })
          : null}
      </p>
    </section>
  );
}

function GuideGroup({
  title,
  guides,
  opener,
  seen,
  since,
}: AllGuidesProps & {
  title: string;
  guides: readonly Guide[];
  /** Null where guides cannot play. */
  opener: OpenGuide | null;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (guides.length === 0) return null;
  return (
    <SettingsGroup title={title}>
      {guides.map((guide, index) => {
        const isSeen = seen.has(guide.id);
        return (
          <GuideListItem
            key={guide.id}
            guide={guide}
            divided={index > 0}
            meta={<GuideFacts guide={guide} isNew={isNovelty(guide, since)} isSeen={isSeen} />}
            action={
              opener ? (
                <GuidePlayButton
                  opener={opener}
                  id={guide.id}
                  label={
                    isSeen ? t("guides.list.replay", "Replay") : t("guides.list.showMe", "Show me")
                  }
                />
              ) : undefined
            }
          />
        );
      })}
    </SettingsGroup>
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
