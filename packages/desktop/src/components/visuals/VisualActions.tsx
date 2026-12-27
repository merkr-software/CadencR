import type { ReactElement } from "react";
import {
  CodeIcon,
  EyeIcon,
  Maximize2Icon,
  RotateCcwIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { CopyButton } from "@/components/CopyButton";
import { MediaButton, type MediaButtonSize } from "@/components/media/MediaToolbar";
import { Separator } from "@/components/ui/separator";
import type { PanZoom } from "@/hooks/usePanZoom";
import { inlineLabel, useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

export type ZoomActions = Pick<PanZoom, "zoomIn" | "zoomOut" | "reset">;

interface VisualActionsProps {
  /** What the rendered view is called: "Diagram", "Chart", "Visual". */
  label: string;
  code: string;
  showingSource: boolean;
  onToggleSource: () => void;
  /** Given for what zooms (a diagram); hidden while its source shows. */
  zoom?: ZoomActions;
  /** Opens it full screen; absent once it is. */
  onExpand?: () => void;
  size?: MediaButtonSize;
  /** On every button: the card header's 44px targets on the phone layout. */
  buttonClassName?: string;
}

function ZoomButtons({
  zoom,
  size,
  className,
}: {
  zoom: ZoomActions;
  size?: MediaButtonSize;
  className?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      <MediaButton
        size={size}
        className={className}
        label={t("conversation.stream.mermaidDiagramView.zoomOut", "Zoom out (−)")}
        onClick={zoom.zoomOut}
      >
        <ZoomOutIcon />
      </MediaButton>
      <MediaButton
        size={size}
        className={className}
        label={t("conversation.stream.mermaidDiagramView.resetZoom0", "Reset zoom (0)")}
        onClick={zoom.reset}
      >
        <RotateCcwIcon />
      </MediaButton>
      <MediaButton
        size={size}
        className={className}
        label={t("conversation.stream.mermaidDiagramView.zoomIn", "Zoom in (+)")}
        onClick={zoom.zoomIn}
      >
        <ZoomInIcon />
      </MediaButton>
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-3.5" />
    </>
  );
}

/**
 * Every action on a diagram, a chart or a visual, in one order: zoom, view
 * source, copy source, full screen. In a message and full screen alike, so
 * nothing is offered in one place only.
 */
export function VisualActions({
  label,
  code,
  showingSource,
  onToggleSource,
  zoom,
  onExpand,
  size = "icon-xs",
  buttonClassName,
}: VisualActionsProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      {zoom && !showingSource && (
        <ZoomButtons zoom={zoom} size={size} className={buttonClassName} />
      )}
      <MediaButton
        size={size}
        className={buttonClassName}
        label={
          showingSource
            ? t("conversation.stream.visualFullscreen.view", "View {{label}}", {
                label: inlineLabel(label),
              })
            : t("conversation.stream.visualChrome.viewSource", "View source")
        }
        onClick={onToggleSource}
      >
        {showingSource ? <EyeIcon /> : <CodeIcon />}
      </MediaButton>
      <CopyButton
        text={code}
        label={t("conversation.stream.visualChrome.copySource", "Copy source")}
        iconClassName={size === "icon-sm" ? "size-4" : "size-3"}
        className={cn(
          "flex items-center justify-center rounded-md hover:bg-accent hover:text-foreground",
          size === "icon-sm" ? "size-8" : "size-6",
          buttonClassName,
        )}
      />
      {onExpand && (
        <MediaButton
          size={size}
          className={buttonClassName}
          label={t("conversation.stream.visualChrome.fullScreen", "Full screen")}
          onClick={onExpand}
        >
          <Maximize2Icon />
        </MediaButton>
      )}
    </>
  );
}
