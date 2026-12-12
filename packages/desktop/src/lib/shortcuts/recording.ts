/**
 * While a shortcut recorder listens for a combo, the app's own shortcuts stand
 * down: the recorder's listener runs after the capture-phase ones, so without
 * this pressing ⌘B to bind it would also fold the sidebar.
 *
 * Checked at event time by both binding engines (`useAppHotkeys`,
 * `useGlobalShortcut`).
 */
let recorders = 0;

export function isRecordingShortcut(): boolean {
  return recorders > 0;
}

/** Marks a recorder as listening; call the returned function when it stops. */
export function beginShortcutRecording(): () => void {
  recorders += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    recorders -= 1;
  };
}
