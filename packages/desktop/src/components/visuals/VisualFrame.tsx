import { useUiTranslation, translateUi, type UiTranslator } from "@/lib/i18n/ui";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { ChevronsDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { VisualError, VisualLoading } from "@/components/visuals/VisualStatus";
import { apiErrorMessage } from "@/lib/api-errors";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import {
  rememberedExpanded,
  rememberedHeight,
  rememberExpanded,
  rememberHeight,
} from "@/lib/visuals/height-cache";
import type { VisualTheme } from "@/lib/visuals/live-theme";
import { visualPalette } from "@/lib/visuals/theme-colors";
import { loadVisualAssets } from "@/lib/visuals/visual-assets";
import { referencedIcons, type VisualIconName } from "@/lib/visuals/visual-icons";
import {
  assembleVisualDocument,
  requestedLibraries,
  type VisualLibrary,
} from "@/lib/visuals/visual-document";
import {
  parseVisualFrameMessage,
  VISUAL_MESSAGE,
  visualFrameSrc,
  type VisualFrameMessage,
} from "@/lib/visuals/visual-protocol";

/** Placeholder height before the visual reports its own. */
const INITIAL_HEIGHT = 96;
/**
 * Taller visuals are clipped to this height instead of flooding the
 * transcript: the frame fades out over its bottom edge, stops scrolling (the
 * faded part would be unreadable) and offers to show the whole visual.
 */
const MAX_HEIGHT = 1600;
/**
 * The whole visual still stops here: one sized from `100vh` grows with every
 * frame resize, and must not grow forever. Past it the frame scrolls.
 */
const MAX_EXPANDED_HEIGHT = 10 * MAX_HEIGHT;
/**
 * A visual at most this much over MAX_HEIGHT shows whole: clipping it would
 * hide fewer pixels than the fade covers, behind a button.
 */
const CLIP_TOLERANCE_PX = 120;
/** How tall the fade at the bottom of a clipped visual is. */
const CLIP_FADE_PX = 72;

/** The inline height of a visual whose content is `height` tall, before "Show the whole visual". */
function collapsedHeight(height: number): number {
  return height > MAX_HEIGHT + CLIP_TOLERANCE_PX ? MAX_HEIGHT : height;
}
const CLIPPED_STYLE = {
  maskImage: `linear-gradient(to bottom, #000 calc(100% - ${CLIP_FADE_PX}px), transparent)`,
};
/** Distinct errors kept: a visual throwing in a loop must not flood the strip. */
const MAX_ERRORS = 3;
/** How long the shell may take to answer before the frame counts as broken. */
const READY_TIMEOUT_MS = 10_000;

interface DocumentSource {
  html: string;
  libraries: readonly VisualLibrary[];
  icons: readonly VisualIconName[];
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
 * Entrance motion plays on a visual's first paint only: not when the app's
 * animations are off, not on a remount of a visual that painted before (a
 * virtualized transcript scrolling back, a theme switch), not in fullscreen.
 */
function playsEntrance(html: string, fullscreen: boolean): boolean {
  return !fullscreen && rememberedHeight(html) === undefined && !animationsDisabled();
}

type FramePhase = "preparing" | "rendering" | "painted";

/** The loader's step: fetching bundled libraries, then waiting for the first paint. */
function loadingLabel(
  phase: FramePhase,
  libraries: readonly string[],
  t: UiTranslator,
  language: string,
): string {
  if (phase === "rendering")
    return t("conversation.stream.visualFrame.renderingVisual", "Rendering visual…");
  return libraries.length > 0
    ? t("conversation.stream.visualFrame.loading", "Loading {{libraries}}…", {
        libraries: new Intl.ListFormat(language).format(libraries),
      })
    : t("conversation.stream.visualFrame.preparingVisual", "Preparing visual…");
}

interface VisualFrameProps {
  /** Rendered once per mount, like `theme`: the shell takes one document per load. */
  html: string;
  theme: VisualTheme;
  /** `fullscreen` fills its parent viewport and forwards Escape out of the iframe. */
  variant?: "inline" | "fullscreen";
  /** Invoked when Escape is pressed while focus is inside the sandboxed frame. */
  onEscape?: () => void;
  /**
   * A `window.cadencr.openFile` request from the visual. Only
   * delivered once the frame holds focus, i.e. after the user clicked into
   * it: a visual cannot act on load.
   */
  onAction?: (action: VisualAction) => void;
}

export type VisualAction = Extract<VisualFrameMessage, { type: typeof VISUAL_MESSAGE.action }>;

/**
 * One HTML visual in the service's sandboxed shell: answers the shell's
 * `ready` with the assembled document, then sizes the frame to the height the
 * visual reports and surfaces its script errors.
 */
export function VisualFrame({
  html,
  theme,
  variant = "inline",
  onEscape,
  onAction,
}: VisualFrameProps) {
  const { t, i18n } = useUiTranslation();
  const fullscreen = variant === "fullscreen";
  const frameRef = useRef<HTMLIFrameElement>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const [src] = useState(visualFrameSrc);
  // Read once per mount, before the first size report remembers a height.
  const [animations] = useState(() => playsEntrance(html, fullscreen));
  const [height, setHeight] = useState(() =>
    fullscreen ? INITIAL_HEIGHT : (rememberedHeight(html) ?? INITIAL_HEIGHT),
  );
  const [phase, setPhase] = useState<FramePhase>("preparing");
  const libraries = useMemo(() => requestedLibraries(html), [html]);
  const icons = useMemo(() => referencedIcons(html), [html]);
  const [errors, setErrors] = useState<string[]>([]);
  const [uncapped, setUncapped] = useState(() => !fullscreen && rememberedExpanded(html));
  const source = useMemo(
    () => ({ html, libraries, icons, theme, animations }),
    [html, libraries, icons, theme, animations],
  );

  useVisualFrameLifecycle({
    frameRef,
    onEscapeRef,
    onActionRef,
    fullscreen,
    source,
    setPhase,
    setErrors,
    setHeight,
  });

  const painted = phase === "painted";
  // A visual that failed before painting anything collapses to its errors.
  const failed = !painted && errors.length > 0;
  // `height` is the content's own; inline, it is clipped at MAX_HEIGHT until the user asks for all of it.
  const clipped = !fullscreen && !uncapped && painted && collapsedHeight(height) < height;
  const frameHeight = failed
    ? 0
    : uncapped
      ? Math.min(height, MAX_EXPANDED_HEIGHT)
      : collapsedHeight(height);
  const expand = () => {
    rememberExpanded(html, Math.min(height, MAX_EXPANDED_HEIGHT));
    setUncapped(true);
  };

  return (
    <>
      <div className={fullscreen && !failed ? "relative min-h-0 flex-1" : "relative"}>
        {!painted && !failed && (
          <VisualLoading overlay label={loadingLabel(phase, libraries, t, i18n.language)} />
        )}
        <iframe
          ref={frameRef}
          src={src}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          title={t("conversation.stream.visualFrame.agentVisual", "Agent visual")}
          // Chromium applies a change of `scrolling` to a loaded frame.
          scrolling={clipped ? "no" : undefined}
          className={
            fullscreen
              ? failed
                ? "block h-0 w-full border-0"
                : "block h-full w-full border-0"
              : "block w-full border-0"
          }
          style={
            fullscreen
              ? undefined
              : { height: frameHeight, ...(clipped ? CLIPPED_STYLE : undefined) }
          }
        />
      </div>
      {clipped && (
        <Button variant="ghost" size="xs" onClick={expand} className="mt-1 text-muted-foreground">
          <ChevronsDownIcon />
          {t("conversation.stream.visualFrame.showWholeVisual", "Show the whole visual")}
        </Button>
      )}
      {/* Below the visual, clear of the actions floating over its top corner. */}
      {errors.map((message) => (
        <VisualError
          key={message}
          message={t("conversation.stream.visualFrame.visualError", "Visual error: {{message}}", {
            message,
          })}
        />
      ))}
    </>
  );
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
  setPhase: Dispatch<SetStateAction<FramePhase>>;
  setErrors: Dispatch<SetStateAction<string[]>>;
  setHeight: Dispatch<SetStateAction<number>>;
}

function useVisualFrameLifecycle({
  frameRef,
  onEscapeRef,
  onActionRef,
  fullscreen,
  source,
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
          // A remount starts as this one shows: clipped, or expanded up to its ceiling.
          rememberHeight(
            html,
            rememberedExpanded(html) ? Math.min(next, MAX_EXPANDED_HEIGHT) : collapsedHeight(next),
          );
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
  }, [frameRef, onEscapeRef, onActionRef, fullscreen, source, setErrors, setHeight, setPhase]);
}
