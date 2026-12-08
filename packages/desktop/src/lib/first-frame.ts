import { desktopBridge } from "./desktop-bridge";

let reported = false;

/**
 * Tells the desktop shell, once, that the app has painted something useful, so
 * it shows its window (`electron/main/startup-reveal.ts`): the window opens
 * hidden beside the service and must not appear empty. Reports after the frame
 * that follows the current commit has been painted. No-op outside the desktop
 * shell.
 */
export function reportFirstFrame(): void {
  if (reported) return;
  reported = true;
  const report = desktopBridge.reportFirstFrame;
  if (!report) return;
  requestAnimationFrame(() => {
    // After the frame's paint, not inside it.
    setTimeout(() => report(documentBackground()), 0);
  });
}

/** The page background as `#rrggbb`, whatever color space the theme uses. */
function documentBackground(): string | null {
  const color = getComputedStyle(document.body).backgroundColor;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
  if (alpha !== 255) return null;
  return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
