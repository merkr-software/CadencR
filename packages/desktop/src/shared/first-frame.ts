/**
 * The renderer has painted something useful, on this background (`#rrggbb` or
 * null): the main window opens hidden until then (`electron/main/startup-reveal.ts`).
 */
export const FIRST_FRAME_CHANNEL = "window:first-frame";

/** An opaque color as the window and its saved state take it: `#rrggbb`. */
export const WINDOW_BACKGROUND_PATTERN = /^#[0-9a-f]{6}$/;
