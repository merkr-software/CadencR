import type { WebContents } from "electron";

import type { BrowserElementSource } from "../../src/shared/browser-source";
import { executeBrowserScript } from "./browser-document-security";
import {
  addCommentBadgeScript,
  clearCommentBadgesScript,
  removeCommentBadgeScript,
} from "./browser-comment-overlay-script";
import { captureElementContext, type CapturedElement } from "./browser-dom";
import { cancelPickerScript } from "./browser-element-context-script";
import { waitForLoad } from "./browser-interactions";
import { tabDiagnostics } from "./browser-manager-utils";
import { browserScreenshotClipScale } from "./browser-screenshot";
import { followHoveredSource } from "./browser-source/hover-source";
import { SourceSession } from "./browser-source/source-session";
import { within } from "./browser-source/within";
import type { ManagedTab } from "./browser-tab-events";
import type { BrowserElementContext } from "./browser-types";

// Anchors whose badge we pinned, per tab. Any page can print the badge-click
// sentinel, so only a click on one of these is trusted to pull keyboard focus.
const pinnedBadges = new WeakMap<ManagedTab, Set<string>>();

export function isPinnedCommentBadge(tab: ManagedTab, anchorId: string): boolean {
  return pinnedBadges.get(tab)?.has(anchorId) ?? false;
}

/** A source found this fast is part of the context; a slower one follows it. */
const SOURCE_GRACE_MS = 150;

const selections = new WeakMap<ManagedTab, Set<AbortController>>();
const pendingSources = new WeakMap<ManagedTab, Map<string, Promise<BrowserElementSource | null>>>();

type SelectionAttempt =
  | { kind: "selected"; context: BrowserElementContext; source: SourceLookup | null }
  | { kind: "navigated" }
  | { kind: "cancelled" };
type SourceLookup = Promise<BrowserElementSource | null>;

/** Escape ends the selection, even with the focus in one of the page's frames. */
function cancelOnEscape(contents: WebContents, cancel: () => void): () => void {
  const onInput = (event: Electron.Event, input: Electron.Input): void => {
    if (input.type !== "keyDown" || input.key !== "Escape") return;
    event.preventDefault();
    cancel();
  };
  contents.on("before-input-event", onInput);
  return () => contents.off("before-input-event", onInput);
}

function captureUntilNavigation(
  tab: ManagedTab,
  anchorId: string | null,
  authorize: () => void,
  selection: AbortController,
): Promise<SelectionAttempt> {
  const contents = tab.webContents;
  const pickerId = crypto.randomUUID();
  const session = new SourceSession(contents, tab.metadata.scopeId);
  const ended = new AbortController();
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      ended.abort();
      contents.off("did-start-navigation", onNavigation);
      contents.off("destroyed", onDestroyed);
      selection.signal.removeEventListener("abort", onCancel);
      action();
    };
    const abandon = (attempt: SelectionAttempt): void =>
      settle(() => {
        void session.close();
        resolve(attempt);
      });
    const fail = (error: unknown): void =>
      settle(() => {
        void session.close();
        reject(error);
      });
    const select = ({ context, probe }: CapturedElement): void =>
      settle(() => {
        const source = probe ? session.resolve(probe) : null;
        void Promise.resolve(source).finally(() => session.close());
        resolve({ kind: "selected", context, source });
      });
    const onNavigation = (details: Electron.WebContentsDidStartNavigationEventParams): void => {
      if (details.isMainFrame && !details.isSameDocument) abandon({ kind: "navigated" });
    };
    const onDestroyed = (): void => fail(new Error("Browser tab closed during element selection."));
    const onCancel = (): void => {
      abandon({ kind: "cancelled" });
      void executeBrowserScript(contents, cancelPickerScript(pickerId)).catch((error: unknown) =>
        console.warn("[browser] element picker was already gone:", error),
      );
    };

    contents.on("did-start-navigation", onNavigation);
    contents.once("destroyed", onDestroyed);
    selection.signal.addEventListener("abort", onCancel);
    void captureElementContext(
      contents,
      {
        tabId: tab.metadata.id,
        url: tab.metadata.url,
        title: tab.metadata.title,
        capturedAt: new Date().toISOString(),
      },
      tabDiagnostics(tab.consoleEntries, tab.networkEntries),
      anchorId,
      () => browserScreenshotClipScale(tab),
      authorize,
      pickerId,
    ).then(select, fail);
    void followHoveredSource(contents, pickerId, session, ended.signal);
  });
}

/**
 * The composer opens at once: when the source is not known yet, the context
 * says so and `resolvePendingSource` gives it. An agent gets one answer, so its
 * call waits.
 */
async function withSource(
  tab: ManagedTab,
  anchorId: string | undefined,
  context: BrowserElementContext,
  lookup: SourceLookup | null,
): Promise<BrowserElementContext> {
  if (!lookup) return context;
  const late = Symbol("late");
  const source = anchorId
    ? await within<BrowserElementSource | null, typeof late>(lookup, SOURCE_GRACE_MS, late)
    : await lookup;
  if (source !== late) return source ? { ...context, source } : context;
  if (anchorId) {
    const pending = pendingSources.get(tab) ?? new Map<string, SourceLookup>();
    pendingSources.set(tab, pending.set(anchorId, lookup));
  }
  return { ...context, sourcePending: true };
}

export async function resolvePendingSource(
  tab: ManagedTab,
  anchorId: string,
): Promise<BrowserElementSource | null> {
  const pending = pendingSources.get(tab);
  const lookup = pending?.get(anchorId);
  pending?.delete(anchorId);
  return (await lookup) ?? null;
}

/** Ends every selection armed on the tab; each one then gives `null`. */
export function cancelElementSelection(tab: ManagedTab): void {
  for (const selection of selections.get(tab) ?? []) selection.abort();
}

/** `null` when the user cancels. */
export async function selectElementContext(
  tab: ManagedTab,
  anchorId?: string,
  authorize: () => void = () => undefined,
): Promise<BrowserElementContext | null> {
  const selection = new AbortController();
  const armed = selections.get(tab) ?? new Set<AbortController>();
  selections.set(tab, armed.add(selection));
  const cancelled = new Promise<void>((resolve) => {
    selection.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const stopEscape = cancelOnEscape(tab.webContents, () => selection.abort());
  try {
    while (!selection.signal.aborted) {
      authorize();
      const attempt = await captureUntilNavigation(tab, anchorId ?? null, authorize, selection);
      if (attempt.kind === "cancelled") return null;
      if (attempt.kind === "navigated") {
        authorize();
        // A navigation destroys the page world that owns the picker promise.
        // Wait for the replacement document, then arm the picker there while the
        // renderer keeps showing the existing visible "picking" state.
        await Promise.race([waitForLoad(tab.webContents), cancelled]);
        authorize();
        continue;
      }
      // Pin a numbered badge to the element the user just picked. The agent/MCP
      // path passes no anchor and gets context without a badge.
      if (anchorId) {
        await executeBrowserScript(tab.webContents, addCommentBadgeScript(anchorId));
        const anchors = pinnedBadges.get(tab) ?? new Set<string>();
        pinnedBadges.set(tab, anchors.add(anchorId));
      }
      const context = await withSource(tab, anchorId, attempt.context, attempt.source);
      authorize();
      return context;
    }
    return null;
  } finally {
    stopEscape();
    armed.delete(selection);
  }
}

export async function removeCommentBadge(tab: ManagedTab, anchorId: string): Promise<void> {
  pinnedBadges.get(tab)?.delete(anchorId);
  pendingSources.get(tab)?.delete(anchorId);
  await executeBrowserScript(tab.webContents, removeCommentBadgeScript(anchorId));
}

export async function clearCommentBadges(tab: ManagedTab): Promise<void> {
  pinnedBadges.delete(tab);
  await executeBrowserScript(tab.webContents, clearCommentBadgesScript());
}
