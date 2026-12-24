/**
 * Brief, global window in which a change of layout is one the reader asked for.
 *
 * At its end the transcript follows what comes in: content growing there pushes
 * what is above it up. That is wrong for a row that grows because the reader
 * unfolded it, or asked for the rest of it: the part they clicked would leave
 * the screen. A component announces such a change here as it makes it, however
 * long after the click it lands (a message fetched whole), and the transcript
 * keeps in place what the reader acted on (`TranscriptScroll.onReaderInput`).
 */
let suppressUntil = 0;

/** Opens the window. Covers a collapsible's height animation and its settling. */
export function suppressAutoScrollPin(durationMs = 320): void {
  const until = Date.now() + durationMs;
  if (until > suppressUntil) suppressUntil = until;
}

/** Whether what changes the layout now was asked for by the reader. */
export function isAutoScrollPinSuppressed(): boolean {
  return Date.now() < suppressUntil;
}
