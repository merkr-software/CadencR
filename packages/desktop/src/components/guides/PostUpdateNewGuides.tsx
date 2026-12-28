import type { ReactElement } from "react";
import { GuideListItem, GuidePlayButton } from "@/components/guides/GuideListItem";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { useOpenGuide } from "@/components/guides/useOpenGuide";
import { useIsMobile } from "@/hooks/useIsMobile";
import { GUIDES } from "@/lib/guides/guide-catalog";
import { guidesNewSince } from "@/lib/guides/guide-eligibility";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isBrowserRemote } from "@/lib/remote/device-token";

const NONE_SEEN: ReadonlySet<string> = new Set();

/**
 * The guides an update brought, offered above its release notes, also when
 * guides are off. Guides only exist in the app's own desktop layout.
 */
export function PostUpdateNewGuides({
  previousVersion,
  onClose,
}: {
  previousVersion: string;
  onClose: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { enabled, seen, isReady, hasFailed } = useGuidePreferences();
  const isPhone = useIsMobile();
  // The dialog waits, busy, for the conversation some guides start.
  const opener = useOpenGuide(onClose);
  if (isPhone || isBrowserRemote()) return null;

  const guides = guidesNewSince(GUIDES, previousVersion, isReady ? seen : NONE_SEEN);
  if (guides.length === 0) return null;
  const ids = guides.map(({ id }) => id);
  const hasTour = ids.length > 1;
  return (
    // Until the preferences arrive the section holds its place unseen, so the
    // release notes under it do not move. Without them it offers every new guide.
    <div className="space-y-2" style={isReady || hasFailed ? undefined : { visibility: "hidden" }}>
      <SettingsGroup
        title={t("guides.whatsNew.title", "New guides")}
        action={
          hasTour ? (
            <GuidePlayButton
              opener={opener}
              id={guides[0].id}
              tour={ids}
              label={t("guides.tour.start", "Discover what's new")}
              variant="default"
            />
          ) : undefined
        }
      >
        {guides.map((guide, index) => (
          <GuideListItem
            key={guide.id}
            guide={guide}
            divided={index > 0}
            action={
              <GuidePlayButton
                opener={opener}
                id={guide.id}
                // The one picked first, then the others: none gets lost.
                tour={hasTour ? [guide.id, ...ids.filter((id) => id !== guide.id)] : undefined}
                label={t("guides.list.showMe", "Show me")}
              />
            }
          />
        ))}
      </SettingsGroup>
      <p className="px-1 text-xs text-muted-foreground">
        {enabled && !hasFailed
          ? t(
              "guides.whatsNew.firstUse",
              "They also open the first time you use the feature, and stay in Settings → Guides.",
            )
          : t("guides.whatsNew.inSettings", "They stay in Settings → Guides.")}
      </p>
    </div>
  );
}
