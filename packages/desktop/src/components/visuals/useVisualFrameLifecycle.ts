import { useLayoutEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import type { VisualTheme } from "@/lib/visuals/live-theme";
import { visualPalette } from "@/lib/visuals/theme-colors";
import { loadVisualAssets } from "@/lib/visuals/visual-assets";
import { assembleVisualDocument, type VisualLibrary } from "@/lib/visuals/visual-document";
import {
  parseVisualFrameMessage,
  VISUAL_MESSAGE,
  type VisualFrameMessage,
} from "@/lib/visuals/visual-protocol";
import { rememberShownHeight } from "./visual-frame-height";

/** Distinct errors kept: a visual throwing in a loop must not flood the strip. */
const MAX_ERRORS = 3;
/** How long the shell may take to answer before the frame counts as broken. */
const READY_TIMEOUT_MS = 10_000;

export type VisualAction = Extract<VisualFrameMessage, { type: typeof VISUAL_MESSAGE.action }>;

export type FramePhase = "preparing" | "rendering" | "painted";

interface DocumentSource {
  html: string;
  libraries: readonly VisualLibrary[];
  icons: readonly string[];
  theme: VisualTheme;
  animations: boolean;
}

async function buildDocument({
  html,
  libraries,
  icons,
  theme,
  animations,
}: DocumentSource): Promise<string> {
  const assets = await loadVisualAssets(libraries, icons);
  return assembleVisualDocument({
    html,
    theme,
    palette: visualPalette(theme),
    animations,
    ...assets,
  });
}

/**
 * How long an action may wait for the user to be inside its frame: the click
 * that triggers it moves focus into the frame, but the parent can receive
 * the frame's message before it sees that focus.
 */
const ACTION_FOCUS_GRACE_MS = 1000;

/**
 * Runs `deliver` once the user is inside `frame` (it holds the parent's
 * focus), now or within `ACTION_FOCUS_GRACE_MS`; drops it otherwise. A visual
 * acting on load, without a click into it, is never heard. Each delivery
 * takes the focus back, so the next action needs the user inside again.
 */
function whenFrameFocused(
  frame: HTMLIFrameElement,
  isCancelled: () => boolean,
  deliver: () => void,
): void {
  const deadline = performance.now() + ACTION_FOCUS_GRACE_MS;
  const check = (): void => {
    if (isCancelled()) return;
    if (document.activeElement === frame) {
      frame.blur();
      deliver();
    } else if (performance.now() < deadline) {
      window.setTimeout(check, 50);
    }
  };
  check();
}

interface VisualFrameLifecycleOptions {
  frameRef: RefObject<HTMLIFrameElement | null>;
  onEscapeRef: RefObject<(() => void) | undefined>;
  onActionRef: RefObject<((action: VisualAction) => void) | undefined>;
  fullscreen: boolean;
  source: DocumentSource;
  heightAlias: string | undefined;
  setPhase: Dispatch<SetStateAction<FramePhase>>;
  setErrors: Dispatch<SetStateAction<string[]>>;
  setHeight: Dispatch<SetStateAction<number>>;
}

/** Loads the visual into its shell, and hears what it reports: its height, errors, requests. */
export function useVisualFrameLifecycle({
  frameRef,
  onEscapeRef,
  onActionRef,
  fullscreen,
  source,
  heightAlias,
  setPhase,
  setErrors,
  setHeight,
}: VisualFrameLifecycleOptions) {
  // Layout effect: the listener must exist before the frame can load and post `ready`.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let cancelled = false;
    let renderPort: MessagePort | undefined;
    let assembled: string | null = null;
    const addError = (message: string) => {
      if (cancelled) return;
      setErrors((current) =>
        current.includes(message) || current.length >= MAX_ERRORS ? current : [...current, message],
      );
    };
    // The document is built while the shell loads; whichever finishes last sends it.
    const send = () => {
      if (cancelled || !renderPort || assembled === null) return;
      renderPort.postMessage({ type: VISUAL_MESSAGE.render, html: assembled });
      assembled = null;
      renderPort.close();
      setPhase((current) => (current === "painted" ? current : "rendering"));
    };
    const { html } = source;
    buildDocument(source).then(
      (built) => {
        assembled = built;
        send();
      },
      (error: unknown) =>
        addError(
          translateUi(
            "conversation.stream.visualFrame.couldNotPrepareTheVisual",
            "Could not prepare the visual: {{error}}",
            { error: apiErrorMessage(error, String(error)) },
          ),
        ),
    );
    const timeout = window.setTimeout(() => {
      if (!renderPort)
        addError(
          translateUi(
            "conversation.stream.visualFrame.theVisualSandboxDidNotLoadIs",
            "The visual sandbox did not load. Is the Cadencr service reachable?",
          ),
        );
    }, READY_TIMEOUT_MS);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const message = parseVisualFrameMessage(event.data);
      if (!message) return;
      if (message.type === VISUAL_MESSAGE.ready) {
        // The opaque shell transfers one port. A later navigation or a
        // second ready message must never receive the assembled document.
        if (renderPort || event.origin !== "null" || event.ports.length !== 1) return;
        renderPort = event.ports[0];
        send();
      } else if (message.type === VISUAL_MESSAGE.size) {
        setPhase("painted");
        if (!fullscreen) {
          const next = Math.max(message.height, 1);
          setHeight(next);
          rememberShownHeight(html, heightAlias, next, frame.clientWidth);
        }
      } else if (message.type === VISUAL_MESSAGE.escape) {
        onEscapeRef.current?.();
      } else if (message.type === VISUAL_MESSAGE.action) {
        whenFrameFocused(
          frame,
          () => cancelled,
          () => onActionRef.current?.(message),
        );
      } else {
        addError(message.message);
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      renderPort?.close();
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
    };
  }, [
    frameRef,
    onEscapeRef,
    onActionRef,
    fullscreen,
    source,
    heightAlias,
    setErrors,
    setHeight,
    setPhase,
  ]);
}
