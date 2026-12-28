import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useRecordGuideBaseline } from "@/components/guides/useRecordGuideBaseline";
import { PostUpdateChangelogDialog } from "@/components/PostUpdateChangelogDialog";
import { SeasonInviteDialog } from "@/components/season/SeasonInviteDialog";
import { readAppLaunch, recordAppLaunch, type AppLaunch } from "@/lib/app-launch";
import { seasonToOffer, type SeasonOffer } from "@/lib/season/season-invite";

type LaunchStep = "changelog" | "invite" | "done";

interface LaunchPlan {
  launch: AppLaunch;
  /** The event to offer season mode for, if any. */
  season: SeasonOffer | null;
}

function planLaunch(): LaunchPlan {
  const launch = readAppLaunch();
  return { launch, season: launch.kind === "same" ? null : seasonToOffer(new Date()) };
}

function firstStep({ launch, season }: LaunchPlan): LaunchStep {
  if (launch.kind === "updated") return "changelog";
  return season != null ? "invite" : "done";
}

/**
 * The dialogs a launch opens on its own, one after the other so they never
 * stack: after an update, the "What's new" changelog, then the season-mode
 * invite during an event; on the very first launch (once onboarding let the app mount), the
 * invite alone. A plain restart opens nothing, and once its dialogs are done
 * nothing here stays mounted.
 */
export function LaunchDialogs(): ReactElement | null {
  // Read before the effect records the running version, and only once.
  const [plan] = useState(planLaunch);
  const [step, setStep] = useState<LaunchStep>(() => firstStep(plan));
  const { launch, season } = plan;
  const finishInvite = useCallback(() => setStep("done"), []);
  useRecordGuideBaseline(launch);

  useEffect(() => {
    if (launch.kind !== "same") recordAppLaunch();
  }, [launch.kind]);

  if (step === "changelog" && launch.kind === "updated") {
    return (
      <PostUpdateChangelogDialog
        previousVersion={launch.previousVersion}
        onClose={() => setStep(season != null ? "invite" : "done")}
      />
    );
  }
  if (step === "invite" && season != null) {
    return <SeasonInviteDialog offer={season} onDone={finishInvite} />;
  }
  return null;
}
