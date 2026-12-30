import { memo, type ComponentType, type ReactElement, type ReactNode } from "react";
import { GitCompareArrowsIcon, PlayIcon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import {
  remoteUnavailableActionLabel,
  type RemoteUnavailableShortcut,
} from "@/lib/mesh/remote-unavailable-actions";
import { notifyRemoteOnly, remoteOnlyReason } from "@/lib/mesh/remote-workspace";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";
import { cn } from "@/lib/utils";

/**
 * The greyed look of an entry that acts on this machine, on another
 * machine's conversation. `aria-disabled`, not `disabled`: a disabled button
 * gets no pointer events, so it could show no tooltip and say nothing on a
 * click.
 */
export const REMOTE_UNAVAILABLE_CLASS =
  "cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground";

interface RemoteReasonTooltipProps {
  label: string;
  machineName: string | null;
  keys?: string[];
  children: ReactNode;
  alignRight?: boolean;
}

/** A greyed entry's tooltip: its name, then where it runs. */
function RemoteReasonTooltip({
  label,
  machineName,
  keys,
  children,
  alignRight,
}: RemoteReasonTooltipProps): ReactElement {
  const reason = remoteOnlyReason(machineName);
  return (
    <ShortcutTooltip
      label={`${label}. ${reason}`}
      content={
        <span className="flex flex-col gap-0.5">
          <span className="text-foreground">{label}</span>
          <span>{reason}</span>
        </span>
      }
      keys={keys}
      alignRight={alignRight}
    >
      {children}
    </ShortcutTooltip>
  );
}

/**
 * An entry greyed on another machine's conversation: one of this machine's
 * shortcut actions (its tooltip shows the live binding), or an entry with no
 * shortcut, named here.
 */
export type RemoteEntry =
  | { action: RemoteUnavailableShortcut }
  | { action: null; id: string; label: string };

export function remoteEntryLabel(entry: RemoteEntry): string {
  return entry.action ? remoteUnavailableActionLabel(entry.action) : entry.label;
}

/** The action's name, the reason under it, and the action's live binding. */
function RemoteOnlyTooltip({
  action,
  ...props
}: Omit<RemoteReasonTooltipProps, "label" | "keys"> & {
  action: RemoteUnavailableShortcut;
}): ReactElement {
  const keys = useShortcutKeys(action);
  return (
    <RemoteReasonTooltip label={remoteUnavailableActionLabel(action)} keys={keys} {...props} />
  );
}

/** A greyed entry's tooltip: with its live binding when it has a shortcut. */
export function RemoteEntryTooltip({
  entry,
  ...props
}: Omit<RemoteReasonTooltipProps, "label" | "keys"> & { entry: RemoteEntry }): ReactElement {
  return entry.action ? (
    <RemoteOnlyTooltip action={entry.action} {...props} />
  ) : (
    <RemoteReasonTooltip label={entry.label} {...props} />
  );
}

interface RemoteUnavailableButtonProps {
  entry: RemoteEntry;
  machineName: string | null;
  icon: ComponentType<{ className?: string }>;
  variant?: "ghost" | "outline";
  /** Show the action's name beside the icon, as the local header's Git button does. */
  showLabel?: boolean;
  /** In a tab strip: the size of the strip's own options. */
  inStrip?: boolean;
  alignRight?: boolean;
}

/** An icon button greyed out: its tooltip and a click say where the action runs. */
export function RemoteUnavailableButton({
  entry,
  machineName,
  icon: Icon,
  variant = "ghost",
  showLabel = false,
  inStrip = false,
  alignRight,
}: RemoteUnavailableButtonProps): ReactElement {
  const label = remoteEntryLabel(entry);
  return (
    <RemoteEntryTooltip entry={entry} machineName={machineName} alignRight={alignRight}>
      <Button
        variant={variant}
        size={showLabel ? "xs" : "icon"}
        aria-label={label}
        aria-disabled="true"
        aria-description={remoteOnlyReason(machineName)}
        data-remote-unavailable={entry.action ?? entry.id}
        onClick={() => notifyRemoteOnly(label, machineName)}
        className={cn(
          "text-muted-foreground",
          showLabel ? "h-7 text-xs" : inStrip ? TOOL_BUTTON_CLASS : "size-7",
          REMOTE_UNAVAILABLE_CLASS,
        )}
      >
        <Icon className={showLabel || inStrip ? "size-3.5" : "size-4"} />
        {showLabel ? <span>{label}</span> : null}
      </Button>
    </RemoteEntryTooltip>
  );
}

const CUSTOM_ACTIONS: RemoteEntry = { action: "custom-actions" };
const GIT_ACTIONS: RemoteEntry = { action: "git-actions" };

/** The header's custom actions and Git controls, greyed out: they run in this machine's checkout. */
export const RemoteHeaderControls = memo(function RemoteHeaderControls({
  machineName,
}: {
  machineName: string | null;
}): ReactElement {
  return (
    <div className="flex shrink-0 items-center gap-1" data-remote-header-controls>
      <RemoteUnavailableButton
        entry={CUSTOM_ACTIONS}
        machineName={machineName}
        icon={PlayIcon}
        variant="outline"
      />
      <RemoteUnavailableButton
        entry={GIT_ACTIONS}
        machineName={machineName}
        icon={GitCompareArrowsIcon}
        variant="outline"
        showLabel
        alignRight
      />
    </div>
  );
});
