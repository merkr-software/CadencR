// Only fixed diagnostics may cross into the agent transcript. Electron,
// page scripts and JSON parsing errors can embed paths, input or stacks.
export const BROWSER_ERROR = {
  invalidSyntax: "Invalid browser request syntax.",
  tooLarge: "Request body too large.",
  noWorkspace:
    "Browser tab is not shared with the agent and has no workspace UI to request approval.",
  cancelled: "Browser agent access request was cancelled.",
  denied: "The user denied agent access to this browser tab.",
  timeout: "Timed out waiting for user approval to access this browser tab.",
  tabClosed: "The browser tab was closed before agent access was approved.",
  windowClosed: "The browser window closed before agent access was approved.",
  navigated: "The browser tab navigated away before agent access was approved.",
  pageChanged: "The page changed before agent access was approved.",
  tabGone: "Browser tab is no longer available.",
  notShared: "Browser tab is not shared with the agent.",
  wrongScope: "Browser tab is not available to this agent scope.",
  cannotInspect:
    "Browser automation cannot inspect local files, non-web pages, or Cadencr origins.",
  retryPage: "Browser page changed during automation. Retry on the current page.",
  originUnavailable: "Browser access is unavailable until Cadencr's listener origins are verified.",
  developmentUrl: "Browser MCP requires a web development URL outside Cadencr's own origins.",
  urlRequired: "Browser URL is required.",
  urlInvalid: "Browser URL is invalid.",
  missingSelector: "Expected a selector or ref.",
  missingWaitTarget: "Expected a selector or text to wait for.",
  invalidClip: "Expected clip to be an object.",
  selectionCancelled: "The user cancelled the element selection.",
  noTab: "No active browser tab.",
  managerUnavailable: "Browser manager is not ready.",
  missingScope: "browser_close_scope_tabs needs a feature scope.",
  emptyCapture:
    "Screenshot returned no image data — the tab is blank or not rendered yet. Use browser_get_snapshot to inspect the page, or wait for it to load.",
} as const;

const publicMessages = [
  ...Object.values(BROWSER_ERROR),
  ...[
    "request object",
    "tool_name",
    "args object",
    "url",
    "script",
    "x",
    "y",
    "value",
    "text",
    "key",
    "clip.x",
    "clip.y",
    "clip.width",
    "clip.height",
  ].map((field) => "Expected " + field + "."),
];

export function publicBridgeError(error: unknown): string {
  const known = error instanceof Error && publicMessages.find((text) => text === error.message);
  return known || "Browser tool failed. Check the arguments and tab access.";
}
