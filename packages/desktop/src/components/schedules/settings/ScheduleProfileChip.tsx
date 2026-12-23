/**
 * Claude's per-schedule profile selector.
 *
 * Profiles are a Claude Code concept — billing identity, not a runtime axis the
 * catalog advertises for every agent — so the knowledge that they exist is
 * confined to this file rather than living as a branch inside the generic chip
 * row (`provider-boundaries.md`). `ScheduleInstruments` renders it
 * unconditionally; it returns `null` for every provider that has no profiles,
 * which is the same shape `ScheduleAccessControl` uses for its own axis.
 *
 * This mirrors `useClaudeProfileSelection` on the session side: the schedule
 * pins a profile for its own runs and never touches the globally active one.
 */
import { useUiTranslation } from "@/lib/i18n/ui";
import { type ReactElement } from "react";
import { ClaudeProfileCombobox } from "@/components/agent-session/ClaudeProfileCombobox";
import { useClaudeCodeProfiles, DEFAULT_CLAUDE_PROFILE_NAME } from "@/api/agentRuntime";
import { PROVIDER_IDS } from "@/lib/providers";
import { runsOnAnotherMachine } from "@/lib/schedules/machine";
import type { ScheduleChipProps } from "./ScheduleModelChip";

/** Claude bills per profile, so a schedule can run under a different one than
 *  the user is working in. Other providers have no equivalent. A profile is
 *  one of this machine's: runs on another machine use that machine's own, so
 *  the chip says so instead of offering a choice the service refuses. */
export function ScheduleProfileChip({
  target,
  onChange,
  runtime,
}: ScheduleChipProps): ReactElement | null {
  const { t } = useUiTranslation();
  const isClaude = runtime.providerId === PROVIDER_IDS.CLAUDE_CODE;
  const elsewhere = runsOnAnotherMachine(target);
  const profiles = useClaudeCodeProfiles({ enabled: isClaude && !elsewhere });
  if (!isClaude) return null;
  if (elsewhere) {
    return (
      <span
        className="truncate px-1.5 text-xs text-muted-foreground"
        title={t(
          "schedules.instruments.profileElsewhereHint",
          "A profile is one of this machine's. Runs on another machine use the profile set there. Choose This machine to pick one.",
        )}
      >
        {t("schedules.instruments.profileElsewhere", "That machine's profile")}
      </span>
    );
  }
  // Nothing to choose between when only the default profile exists — but that
  // is only knowable once the query answers. Folding the unresolved case into
  // the same check reads as "no profiles" while the fetch is in flight, so the
  // chip would pop in when it settled, and a failure would be indistinguishable
  // from a provider that simply has none. Deferring to the combobox lets it
  // show its own loading and error states, as it does in the composer.
  const isResolved = !profiles.isLoading && !profiles.isError;
  if (isResolved && (profiles.data?.profiles?.length ?? 0) === 0) return null;
  // Preserve the shown provider if selecting a profile would otherwise fall
  // back to a different global provider.
  const provider =
    target.kind === "new_conversation" && runtime.providerId !== runtime.newSessionProviderId
      ? runtime.providerId
      : target.provider;
  return (
    <ClaudeProfileCombobox
      value={runtime.profile ?? profiles.data?.active ?? DEFAULT_CLAUDE_PROFILE_NAME}
      profiles={profiles.data?.profiles ?? []}
      isLoading={profiles.isLoading}
      isError={profiles.isError}
      onChange={(profile) => onChange({ ...target, provider, profile })}
      variant="instrument"
      label={t("conversation.stream.claudeProfileCombobox.profile", "Profile")}
    />
  );
}
