import { useMemo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SendIcon } from "lucide-react";
import type { Schedule } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useCountdownTick } from "@/hooks/useCountdownTick";
import { fireAndForget, useSchedules } from "@/hooks/useSchedules";
import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import {
  describeRecurrence,
  formatAbsolute,
  formatRelative,
  scheduleTitle,
} from "@/lib/schedules/format";
import { scheduleIcon } from "@/lib/schedules/icon";
import { scheduleState, scheduleStateLabel } from "@/lib/schedules/status";
import { cn } from "@/lib/utils";
import { HOME_META_CLASS, HOME_ROW_CLASS } from "./home-row";
import { useEditSchedule } from "./HomeScheduleEditor";
import { HomeReading, HomeSection, type HomeSectionProps } from "./HomeSection";

/** What will start in this conversation on its own, and when; each can be changed, sent or paused here. */
export function HomeSchedules({ conversation }: HomeSectionProps): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const controls = useSchedules({ feature_id: conversation.featureId }, conversation.active);
  const openEditor = useEditSchedule();
  const shown = controls.schedules.filter((schedule) => !schedule.completed);
  const showAll = (): void => void navigate({ to: "/schedules" });
  const edit = (schedule: Schedule): void => {
    // This conversation's editor only writes messages: an action is changed on the page.
    if (schedule.target.kind === "custom_action") return showAll();
    openEditor(schedule);
  };
  return (
    <HomeSection
      id="schedules"
      count={shown.length > 1 ? shown.length : undefined}
      openLabel={t("workspace.home.schedules.open", "Open the schedules")}
      onOpen={showAll}
    >
      <HomeReading
        error={controls.error}
        failure={t("workspace.home.schedules.failed", "The schedules could not be read")}
        loading={controls.isLoading}
        onRetry={controls.refetch}
      />
      <ul>
        {shown.map((schedule) => (
          <ScheduleLine
            key={schedule.id}
            schedule={schedule}
            busy={controls.isMutating}
            onEdit={() => edit(schedule)}
            onSendNow={() => fireAndForget(controls.runNow(schedule))}
            onToggle={(enabled) => fireAndForget(controls.setEnabled(schedule.id, enabled))}
          />
        ))}
      </ul>
    </HomeSection>
  );
}

function ScheduleLine({
  schedule,
  busy,
  onEdit,
  onSendNow,
  onToggle,
}: {
  schedule: Schedule;
  busy: boolean;
  onEdit: () => void;
  onSendNow: () => void;
  onToggle: (enabled: boolean) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const title = scheduleTitle(schedule);
  const Icon = scheduleIcon(schedule);
  return (
    <li className="group/schedule flex items-center gap-2">
      <button
        type="button"
        title={t("schedules.actions.edit", "Edit")}
        onClick={onEdit}
        className={cn(HOME_ROW_CLASS, "mr-0 w-auto flex-1 items-start py-1")}
      >
        <Icon
          aria-hidden
          className={cn(
            "mt-0.5 size-4 shrink-0",
            schedule.enabled ? "text-[var(--acc-cyan)]" : "text-muted-foreground/70",
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" title={schedule.prompt}>
            {title}
          </span>
          <ScheduleTiming schedule={schedule} />
        </span>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={busy}
        aria-label={t(
          "conversation.stream.sessionSchedulesBanner.sendThisScheduledMessageNow",
          "Send this scheduled message now",
        )}
        title={t("conversation.stream.sessionSchedulesBanner.sendNow", "Send now")}
        onClick={onSendNow}
        className="text-muted-foreground transition-opacity duration-150 group-focus-within/schedule:opacity-100 group-hover/schedule:opacity-100 can-hover:opacity-0 phone:size-11"
      >
        <SendIcon className="size-3.5" />
      </Button>
      <Switch
        size="sm"
        className="phone:hit-area"
        checked={schedule.enabled}
        onCheckedChange={onToggle}
        aria-label={t("workspace.home.schedules.enabled", "{{title}} is on", { title })}
      />
    </li>
  );
}

/** When it goes next (or why it won't), what it checks first, and how often. */
function ScheduleTiming({ schedule }: { schedule: Schedule }): ReactElement {
  const { t, i18n } = useUiTranslation();
  const { enabled, next_run_at: nextRunAt, condition } = schedule;
  const next = useMemo(
    () => (enabled && nextRunAt ? new Date(nextRunAt) : null),
    [enabled, nextRunAt],
  );
  // The time left moves on its own.
  useCountdownTick(next);
  const state = scheduleState(schedule);
  return (
    <span className={cn("block truncate", HOME_META_CLASS)}>
      <span
        title={next ? formatAbsolute(next, i18n.language) : undefined}
        className={cn(
          state === "failed" && "font-medium text-destructive",
          state === "upcoming" && "font-medium text-foreground",
        )}
      >
        {next && state !== "failed"
          ? formatRelative(next, i18n.language)
          : scheduleStateLabel(t, state)}
      </span>
      {" · "}
      {condition && (
        <UiTrans
          i18nKey="conversation.stream.sessionSchedulesBanner.ifCommandFails"
          defaults="If <command>{{command}}</command> fails · "
          values={{ command: condition.command }}
          components={{ command: <code className="font-mono text-[11px] text-foreground/80" /> }}
        />
      )}
      {describeRecurrence(schedule.recurrence, i18n.language)}
    </span>
  );
}
