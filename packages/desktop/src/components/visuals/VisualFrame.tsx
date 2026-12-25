import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useMemo, useRef, useState } from "react";
import { ChevronsDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  type FramePhase,
  useVisualFrameLifecycle,
  type VisualAction,
} from "@/components/visuals/useVisualFrameLifecycle";
import {
  frameLayout,
  rememberExpansion,
  useFrameHeight,
} from "@/components/visuals/visual-frame-height";
import { VisualError, VisualLoading } from "@/components/visuals/VisualStatus";
import { cn } from "@/lib/utils";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { rememberedExpanded, rememberedHeight } from "@/lib/visuals/height-cache";
import type { VisualTheme } from "@/lib/visuals/live-theme";
import { referencedIcons } from "@/lib/visuals/visual-icons";
import { requestedLibraries } from "@/lib/visuals/visual-document";
import { visualFrameSrc } from "@/lib/visuals/visual-protocol";

/** How tall the fade at the bottom of a clipped visual is. */
const CLIP_FADE_PX = 72;
const CLIPPED_STYLE = {
  maskImage: `linear-gradient(to bottom, #000 calc(100% - ${CLIP_FADE_PX}px), transparent)`,
};

/**
 * Entrance motion plays on a visual's first paint only: not when the app's
 * animations are off, not on a remount of a visual that painted before (a
 * virtualized transcript scrolling back, a theme switch), not in fullscreen.
 */
function playsEntrance(html: string, fullscreen: boolean): boolean {
  return !fullscreen && rememberedHeight(html) === undefined && !animationsDisabled();
}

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

/** `hidden` only takes its room, until the visual has painted. */
function ShowWholeButton({ onClick, hidden }: { onClick: () => void; hidden: boolean }) {
  const { t } = useUiTranslation();
  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={onClick}
      className={cn("mt-1 text-muted-foreground", hidden && "invisible")}
    >
      <ChevronsDownIcon />
      {t("conversation.stream.visualFrame.showWholeVisual", "Show the whole visual")}
    </Button>
  );
}

interface VisualFrameProps {
  /** Rendered once per mount, like `theme`: the shell takes one document per load. */
  html: string;
  theme: VisualTheme;
  /** `fullscreen` fills its parent viewport and forwards Escape out of the iframe. */
  variant?: "inline" | "fullscreen";
  /** Another name its height is remembered under (see `HtmlVisual`). */
  heightAlias?: string;
  /** Invoked when Escape is pressed while focus is inside the sandboxed frame. */
  onEscape?: () => void;
  /**
   * A `window.cadencr.openFile` request from the visual. Only
   * delivered once the frame holds focus, i.e. after the user clicked into
   * it: a visual cannot act on load.
   */
  onAction?: (action: VisualAction) => void;
}

/**
 * One HTML visual in the service's sandboxed shell: answers the shell's
 * `ready` with the assembled document, then sizes the frame to the height the
 * visual reports and surfaces its script errors.
 */
export function VisualFrame({
  html,
  theme,
  variant = "inline",
  heightAlias,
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
  const [height, setHeight] = useFrameHeight(html, fullscreen, frameRef);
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
    heightAlias,
    setPhase,
    setErrors,
    setHeight,
  });

  const painted = phase === "painted";
  // A visual that failed before painting anything collapses to its errors.
  const failed = !painted && errors.length > 0;
  const { frameHeight, clipped, wasClipped } = frameLayout({
    height,
    fullscreen,
    uncapped,
    painted,
    failed,
  });
  const expand = () => {
    rememberExpansion(html, heightAlias, height, frameRef.current?.clientWidth ?? 0);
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
      {(clipped || wasClipped) && <ShowWholeButton onClick={expand} hidden={wasClipped} />}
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
