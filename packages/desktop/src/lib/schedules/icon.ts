import { CalendarClockIcon, RepeatIcon, SquareTerminalIcon, type LucideIcon } from "lucide-react";
import type { Schedule } from "@/api/generated";

/** What starts a schedule: a command that fails, the clock again and again, or a date. */
export function scheduleIcon({ condition, recurrence }: Schedule): LucideIcon {
  if (condition) return SquareTerminalIcon;
  return recurrence.kind === "once" ? CalendarClockIcon : RepeatIcon;
}
