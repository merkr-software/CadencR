import { useEffect, useState, type ReactElement } from "react";
import { Loader2, Snowflake } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLanguageSettingState } from "@/lib/i18n/LanguageProvider";
import { useUiTranslation } from "@/lib/i18n/ui";
import { markSeasonOffered } from "@/lib/season/season-invite";
import { useSeasonMode } from "@/lib/season/season-setting";

type InvitePhase = "waiting" | "open" | "closed";

interface SeasonInviteDialogProps {
  /** The holiday season this invite is for (see `seasonToOffer`). */
  season: string;
  /** The invite is over: dismissed, accepted, or not needed. */
  onDone: () => void;
}

/**
 * Offers season mode once per holiday season. `LaunchDialogs` mounts it on
 * the launch that follows an update (after the changelog) or right after
 * onboarding, only when `seasonToOffer` found a season to offer. It waits for
 * the setting's first read and for the onboarding's language suggestion to be
 * answered, and steps aside when the mode is already on.
 *
 * Turning the mode on goes through the setting: the dialog closes once the
 * backend confirms it, and a failed write keeps it open (`useSetting` toasts).
 */
export function SeasonInviteDialog({
  season,
  onDone,
}: SeasonInviteDialogProps): ReactElement | null {
  const { t } = useUiTranslation();
  const { enabled, setEnabled, isFetched, isSaving } = useSeasonMode();
  const { suggestedLanguage } = useLanguageSettingState();
  const [phase, setPhase] = useState<InvitePhase>("waiting");

  if (phase === "waiting" && isFetched && suggestedLanguage == null) {
    setPhase(enabled ? "closed" : "open");
  }
  // Closes on the backend's confirmation, never on the click.
  if (phase === "open" && enabled) setPhase("closed");

  useEffect(() => {
    if (phase === "open") markSeasonOffered(season);
    if (phase === "closed") onDone();
  }, [phase, season, onDone]);

  if (phase !== "open") return null;
  const dismiss = (): void => {
    if (!isSaving) setPhase("closed");
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Snowflake className="size-4 text-[var(--acc-cyan)]" aria-hidden />
            {t("appearance.season.invite.title", "Let it snow in Cadencr?")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "appearance.season.invite.description",
              "Season mode adds a light snowfall and a small garland along the top of the window, over any theme. Turn it off anytime from the snowflake button or Settings → Appearance.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter aria-busy={isSaving}>
          {isSaving && <Loader2 className="size-4 self-center animate-spin" aria-hidden />}
          <Button variant="outline" disabled={isSaving} onClick={dismiss}>
            {t("appearance.season.invite.notNow", "Not now")}
          </Button>
          <Button disabled={isSaving} onClick={() => setEnabled(true)}>
            {t("appearance.season.invite.turnOn", "Turn on season mode")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
