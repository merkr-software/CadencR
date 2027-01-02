import { memo, type ReactElement } from "react";
import { useGlobalShortcutById, useShortcut } from "@/hooks/useShortcut";
import {
  REMOTE_UNAVAILABLE_SHORTCUTS,
  remoteUnavailableActionLabel,
  type RemoteUnavailableShortcut,
} from "@/lib/mesh/remote-unavailable-actions";
import { notifyRemoteOnly } from "@/lib/mesh/remote-workspace";

/**
 * Bound in the capture phase on a local conversation too: the same hook here
 * keeps the same matching (⌥⌘1–9 is matched by `e.code`, since Option turns
 * the digit's `e.key` into ¡ on macOS or & on AZERTY).
 */
const CAPTURE_PHASE: ReadonlySet<RemoteUnavailableShortcut> = new Set([
  "branch-menu",
  "git-actions",
  "custom-actions",
  "custom-action-run-1-9",
  "content-search",
  "edit-label",
]);

interface ShortcutProps {
  id: RemoteUnavailableShortcut;
  machineName: string | null;
}

function sayWhereItRuns(id: RemoteUnavailableShortcut, machineName: string | null) {
  return (event: KeyboardEvent): void => {
    event.preventDefault();
    notifyRemoteOnly(remoteUnavailableActionLabel(id), machineName);
  };
}

const BubbleShortcut = memo(function BubbleShortcut({ id, machineName }: ShortcutProps): null {
  useShortcut(id, sayWhereItRuns(id, machineName));
  return null;
});

const CaptureShortcut = memo(function CaptureShortcut({ id, machineName }: ShortcutProps): null {
  useGlobalShortcutById(id, sayWhereItRuns(id, machineName));
  return null;
});

/**
 * Another machine's conversation mounts no pane or Git control of this
 * machine, so their shortcuts would do nothing. Each one says why instead:
 * one info toast, the same reason the greyed entries show.
 */
export function RemoteUnavailableShortcuts({
  machineName,
}: {
  machineName: string | null;
}): ReactElement {
  return (
    <>
      {REMOTE_UNAVAILABLE_SHORTCUTS.map((id) =>
        CAPTURE_PHASE.has(id) ? (
          <CaptureShortcut key={id} id={id} machineName={machineName} />
        ) : (
          <BubbleShortcut key={id} id={id} machineName={machineName} />
        ),
      )}
    </>
  );
}
