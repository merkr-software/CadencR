import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { XIcon } from "lucide-react";
import { KBD_HINT_PROPS } from "@/components/KbdShortcut";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { lazyChunk } from "@/components/lazy/lazy-chunk";
import { isLargeCodeBlock } from "@/components/markdown/LargeCodeBlock";
import { MediaButton } from "@/components/media/MediaToolbar";
import { PhoneViewerHeader } from "@/components/PhoneViewerHeader";
import { Separator } from "@/components/ui/separator";
import { VisualActions, type ZoomActions } from "@/components/visuals/VisualActions";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { cn } from "@/lib/utils";

// The highlighted source (highlight.js) loads the first time it is shown.
const VisualSource = lazyChunk(() =>
  import("@/components/visuals/VisualChrome").then((module) => module.VisualSource),
);

/** Full-screen keys, modal-local like the image lightbox's: not app-wide shortcuts. */
const ZOOM_KEYS: Partial<Record<string, keyof ZoomActions>> = {
  "+": "zoomIn",
  "=": "zoomIn",
  "-": "zoomOut",
  "0": "reset",
};

/** The viewer's header: its title, its actions, then Close. */
function FullscreenHeader({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const closeLabel = t(
    "conversation.stream.mermaidDiagramView.exitFullScreenEsc",
    "Exit full screen (Esc)",
  );
  if (phone) {
    return (
      <PhoneViewerHeader title={title} closeLabel={closeLabel} onClose={onClose}>
        {children}
      </PhoneViewerHeader>
    );
  }
  return (
    <div
      className={cn(
        "flex h-12 shrink-0 items-center gap-1 border-b border-border pr-3 pl-4",
        // The window's own buttons sit over this corner.
        HAS_MAC_WINDOW_CONTROLS && "pl-22",
      )}
    >
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      <span {...KBD_HINT_PROPS} className="mr-2 text-xs text-muted-foreground">
        {t("conversation.stream.mermaidDiagramView.escToClose", "Esc to close")}
      </span>
      {children}
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
      <MediaButton size="icon-sm" label={closeLabel} onClick={onClose}>
        <XIcon />
      </MediaButton>
    </div>
  );
}

function FullscreenSource({ code, language }: { code: string; language: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {isLargeCodeBlock(code) ? (
        <pre className="overflow-x-auto p-3 text-xs leading-relaxed">
          <code>{code}</code>
        </pre>
      ) : (
        <LazyBoundary label={t("lazy.labels.source", "source")} variant="inline">
          <VisualSource code={code} language={language} />
        </LazyBoundary>
      )}
    </div>
  );
}

/**
 * A diagram, a chart or a visual full screen: the actions it has in the
 * message in a header bar, over the rendering or its source. The rendering
 * stays mounted behind the source, so coming back neither recompiles a chart
 * nor reloads a visual's frame.
 */
export function FullscreenVisualLayout({
  label,
  code,
  sourceLanguage,
  zoom,
  padded = true,
  onClose,
  children,
}: {
  label: string;
  code: string;
  sourceLanguage: string;
  zoom?: ZoomActions;
  /** Room around the rendering; off for one that scrolls to the window's edges. */
  padded?: boolean;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  const [showSource, setShowSource] = useState(false);
  const toggleSource = useCallback(() => setShowSource((shown) => !shown), []);
  // It loads after the dialog has settled its focus the first time, and a click
  // on the drawing drops it: it holds the focus itself for its keys to work.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => rootRef.current?.focus(), []);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const action = ZOOM_KEYS[event.key];
    if (!action || !zoom || showSource) return;
    event.preventDefault();
    zoom[action]();
  };
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={onKeyDown}
    >
      <FullscreenHeader title={label} onClose={onClose}>
        <VisualActions
          size="icon-sm"
          label={label}
          code={code}
          showingSource={showSource}
          onToggleSource={toggleSource}
          zoom={zoom}
        />
      </FullscreenHeader>
      {showSource && <FullscreenSource code={code} language={sourceLanguage} />}
      <div
        className={cn("min-h-0 flex-1 flex-col", padded && "p-6", showSource ? "hidden" : "flex")}
      >
        {children}
      </div>
    </div>
  );
}
