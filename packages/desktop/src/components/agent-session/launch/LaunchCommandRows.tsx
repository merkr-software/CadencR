import type { ReactElement, ReactNode } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { commandWindow, type LaunchSetup } from "@/lib/launch/launch-plan";
import { cn } from "@/lib/utils";
import { COMMAND_ROW_PX, inPath, outPath, throughPath } from "./launch-geometry";
import { LaunchRailRow, type LaunchEdge } from "./LaunchRail";

interface LaunchCommandRowsProps {
  setup: LaunchSetup;
  /** The setup's lane. */
  lane: number;
  /** The agent's lane runs past these rows. */
  passesBy: boolean;
  /** Every command instead of the ones around the one under way. */
  all: boolean;
  /** What the command under way prints, beside it. */
  output?: ReactNode;
}

/** The setup's commands, in order, down its own lane. */
export function LaunchCommandRows({
  setup,
  lane,
  passesBy,
  all,
  output,
}: LaunchCommandRowsProps): ReactElement {
  const { t } = useUiTranslation();
  const { before, shown, after } = all
    ? { before: 0, shown: setup.commands, after: 0 }
    : commandWindow(setup);
  const edges = (last: boolean): LaunchEdge[] => [
    ...(passesBy ? [{ path: throughPath(lane - 1, COMMAND_ROW_PX) }] : []),
    { path: inPath(lane, COMMAND_ROW_PX, "command") },
    ...(last ? [] : [{ path: outPath(lane, COMMAND_ROW_PX, "command") }]),
  ];
  return (
    <>
      {before > 0 && (
        <LaunchRailRow lane={lane} size="command" state="done" edges={edges(false)}>
          <span className="text-[11px] text-muted-foreground/80 tabular-nums">
            {t("conversation.launch.commandsDone", {
              count: before,
              defaultValue_one: "{{count}} command done",
              defaultValue_other: "{{count}} commands done",
            })}
          </span>
        </LaunchRailRow>
      )}
      {shown.map((command, index) => (
        <LaunchRailRow
          key={before + index}
          lane={lane}
          size="command"
          state={command.state}
          edges={edges(after === 0 && index === shown.length - 1)}
          // One that scrolls into a long list does not wait for the drawing.
          delayMs={before > 0 ? 0 : 240 + index * 45}
        >
          <span
            title={command.text}
            className={cn(
              "min-w-0 truncate font-mono text-[11px] transition-colors duration-300",
              command.state === "active" && "max-w-[60%] shrink-0 text-foreground/90",
              command.state === "done" && "text-muted-foreground",
              command.state === "pending" && "text-muted-foreground/75",
              command.state === "error" && "text-[var(--acc-red)]",
            )}
          >
            {command.text}
          </span>
          {command.state === "active" && output}
        </LaunchRailRow>
      ))}
      {after > 0 && (
        <LaunchRailRow lane={lane} size="command" state="pending" edges={edges(true)}>
          <span className="text-[11px] text-muted-foreground/75 tabular-nums">
            {t("conversation.launch.commandsLeft", {
              count: after,
              defaultValue_one: "{{count}} more command",
              defaultValue_other: "{{count}} more commands",
            })}
          </span>
        </LaunchRailRow>
      )}
    </>
  );
}
