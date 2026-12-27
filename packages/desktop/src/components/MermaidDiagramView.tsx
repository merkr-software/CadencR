import { useMemo, type ReactElement } from "react";
import { RichPreviewFade } from "@/components/markdown/RichPreview";
import { usePanZoom, type PanZoom, type PanZoomFit } from "@/hooks/usePanZoom";
import { useUiTranslation } from "@/lib/i18n/ui";
import { sanitizeDiagramSvg } from "@/lib/sanitize-diagram-svg";
import { formatKey } from "@/lib/shortcuts/format";
import { cn } from "@/lib/utils";

const PAN_MODIFIER = formatKey("mod");

/** A drawn diagram and its zoom, shared by its viewport and the actions around it. */
export interface Diagram {
  /** Sanitized: the only markup its viewport injects. */
  svg: string;
  panZoom: PanZoom;
}

/**
 * Both renderers' final SVG passes through the same local sanitizer before
 * entering the app document.
 */
export function useDiagram(svg: string, fit: PanZoomFit): Diagram {
  const safe = useMemo(() => sanitizeDiagramSvg(svg), [svg]);
  const panZoom = usePanZoom(safe, fit, { pinch: fit === "contain" });
  return useMemo(() => ({ svg: safe, panZoom }), [safe, panZoom]);
}

function DiagramSvg({ diagram }: { diagram: Diagram }): ReactElement {
  return (
    <div
      className="[&_svg]:block [&_svg]:h-full [&_svg]:w-full [&_svg]:max-w-none"
      style={diagram.panZoom.contentStyle}
      dangerouslySetInnerHTML={{ __html: diagram.svg }}
    />
  );
}

/**
 * A diagram in a scrollable zoom viewport: native two-finger scroll pans both
 * axes, pinch zooms around the pointer, Cmd/Ctrl + drag pans. Full screen, it
 * fills its parent, pans with a finger and zooms with a pinch.
 */
export function DiagramViewport({
  diagram,
  fullscreen = false,
}: {
  diagram: Diagram;
  fullscreen?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { panZoom } = diagram;
  return (
    <div
      ref={panZoom.containerRef}
      onPointerDown={panZoom.onPointerDown}
      onPointerMove={panZoom.onPointerMove}
      onPointerUp={panZoom.onPointerUp}
      className={cn(
        "flex overflow-auto overscroll-contain",
        fullscreen ? "min-h-0 flex-1 touch-pan-x touch-pan-y" : "max-h-[32rem]",
        panZoom.isPanning ? "cursor-grabbing select-none" : "cursor-default",
      )}
      title={t(
        "conversation.stream.mermaidDiagramView.scrollToPanPinchToZoom",
        "Scroll to pan · pinch to zoom · {{PAN_MODIFIER}}-drag to pan",
        { PAN_MODIFIER },
      )}
    >
      <DiagramSvg diagram={diagram} />
    </div>
  );
}

/** A diagram is never shrunk below this in the phone preview; taller ones fade out. */
const PREVIEW_MAX_HEIGHT = 240;

/**
 * The phone layout's inline diagram: fitted to the column, clipped at 240px
 * with a fade, never scrolling (so a swipe over it scrolls the transcript). A
 * tap anywhere on it opens it full screen, like the header's button.
 */
export function DiagramPhonePreview({
  diagram,
  onExpand,
}: {
  diagram: Diagram;
  onExpand: () => void;
}): ReactElement {
  const { height } = diagram.panZoom.contentStyle;
  const clipped = typeof height === "number" && height > PREVIEW_MAX_HEIGHT;
  return (
    <div className="relative cursor-zoom-in" data-diagram-preview onClick={onExpand}>
      <div ref={diagram.panZoom.containerRef} className="flex max-h-60 overflow-hidden">
        <DiagramSvg diagram={diagram} />
      </div>
      {clipped && <RichPreviewFade />}
    </div>
  );
}
