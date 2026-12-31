import { toast } from "@/lib/toast";
import { SETTINGS_ANCHORS } from "@/components/settings/settings-anchor-ids";
import { toastError } from "@/lib/api-errors";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import type { GuideId } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import { openSettingsSection } from "@/lib/settings-navigation";
import type { PlayingGuide } from "@/stores/guide-store";

export interface GuideTour {
  /** Undefined for a guide played alone. */
  progress: string | undefined;
  next: GuideId | undefined;
  /** Call as the next guide opens: this one is over. */
  markSeen: () => void;
  /** Call when the user leaves: says where the rest of the tour is, if any. */
  sayWhatIsLeft: () => void;
}

/** What surrounds a guide opened with others (`PlayingGuide.tour`). */
export function useGuideTour({ id, tour }: PlayingGuide): GuideTour {
  const { t } = useUiTranslation();
  const { seen, markSeen } = useGuidePreferences();
  const position = tour.indexOf(id);
  const following = tour.slice(position + 1);
  const sayWhatIsLeft = (): void => {
    const count = following.filter((other) => !seen.has(other)).length;
    if (count === 0) return;
    const message = t("guides.tour.left", "{{count}} guides left to discover", {
      count,
      defaultValue_one: "{{count}} guide left to discover",
    });
    toast(message, {
      action: {
        label: t("guides.tour.showLeft", "Show"),
        onClick: () => {
          openSettingsSection(SETTINGS_ANCHORS.guidesList).catch((error: unknown) =>
            toastError(error, t("guides.tour.openError", "Could not open the guides")),
          );
        },
      },
    });
  };
  return {
    progress:
      tour.length > 1
        ? t("guides.tour.progress", "What's new · {{current}} of {{total}}", {
            current: position + 1,
            total: tour.length,
          })
        : undefined,
    next: following[0],
    markSeen: () => markSeen(id),
    sayWhatIsLeft,
  };
}
