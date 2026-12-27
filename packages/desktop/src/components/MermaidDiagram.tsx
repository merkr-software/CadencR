import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { AlertTriangleIcon, Loader2Icon, WorkflowIcon } from "lucide-react";
import { CodeBlockShell } from "@/components/CodeBlockShell";
import { DiagramPhonePreview, DiagramViewport, useDiagram } from "@/components/MermaidDiagramView";
import { VisualActions } from "@/components/visuals/VisualActions";
import { VisualSource } from "@/components/visuals/VisualChrome";
import { VISUAL_BLOCK_MARGIN } from "@/components/visuals/VisualStatus";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useTheme } from "@/hooks/useTheme";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  cachedMermaidSvg,
  namespaceSvgIds,
  renderBeautifulMermaid,
  renderWithMermaid,
} from "@/lib/mermaid-render";
import { openVisualFullscreen } from "@/stores/visual-fullscreen-store";

/** Per-instance id prefix, so no two copies of a diagram share ids. */
let instanceCounter = 0;

type DiagramRender =
  | { status: "loading" }
  /** `expandedSvg` gives the same drawing under ids of its own, for full screen. */
  | { status: "ready"; svg: string; expandedSvg: () => string }
  | { status: "error"; message: string };

type FallbackState =
  | { status: "loading" }
  | { status: "ready"; svg: string }
  | { status: "error"; message: string };

/**
 * Mermaid's own renderer, for the kinds beautiful-mermaid does not draw.
 * Its SVG is not namespaced: mermaid's `<style>` selects its root by id.
 */
function useMermaidFallback(code: string, enabled: boolean): FallbackState {
  const appearance = useTheme().theme.appearance;
  const cached = enabled ? cachedMermaidSvg(code, appearance) : undefined;
  const [state, setState] = useState<FallbackState>({ status: "loading" });
  useEffect(() => {
    if (!enabled || cachedMermaidSvg(code, appearance) !== undefined) return;
    let cancelled = false;
    setState({ status: "loading" });
    renderWithMermaid(code, appearance).then(
      (svg) => {
        if (!cancelled) setState({ status: "ready", svg });
      },
      (err: unknown) => {
        if (!cancelled) setState({ status: "error", message: apiErrorMessage(err, String(err)) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, appearance, enabled]);
  // A cached render shows immediately: no loader flash on remount or theme switch.
  return cached === undefined ? state : { status: "ready", svg: cached };
}

function useDiagramRender(code: string): DiagramRender {
  const [prefix] = useState(() => `bm${instanceCounter++}-`);
  const beautiful = useMemo(() => {
    const svg = renderBeautifulMermaid(code);
    if (svg === null) return null;
    return {
      status: "ready" as const,
      svg: namespaceSvgIds(svg, prefix),
      expandedSvg: () => namespaceSvgIds(svg, `${prefix}fs-`),
    };
  }, [code, prefix]);
  const fallback = useMermaidFallback(code, beautiful === null);
  if (beautiful) return beautiful;
  return fallback.status === "ready" ? { ...fallback, expandedSvg: () => fallback.svg } : fallback;
}

function DiagramLoading(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
      <Loader2Icon className="size-3 animate-spin" />
      <span>{t("conversation.stream.mermaidDiagram.renderingDiagram", "Rendering diagram…")}</span>
    </div>
  );
}

function DiagramError({ message, code }: { message: string; code: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      <div className="flex items-center gap-1.5 border-b border-border bg-destructive/10 px-3 py-1 text-xs text-destructive">
        <AlertTriangleIcon className="size-3 shrink-0" />
        <span>
          {t(
            "conversation.stream.mermaidDiagram.couldNotRenderDiagram",
            "Could not render diagram:",
          )}{" "}
          {message}
        </span>
      </div>
      <VisualSource code={code} language="text" />
    </>
  );
}

/**
 * A ` ```mermaid ` fence in its card. Every action sits in the card's header,
 * clear of the drawing, and is the same full screen.
 */
const MermaidDiagram = memo(function MermaidDiagram({ code }: { code: string }) {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const [showSource, setShowSource] = useState(false);
  const toggleSource = useCallback(() => setShowSource((shown) => !shown), []);
  const drawn = useDiagramRender(code);
  const diagram = useDiagram(
    drawn.status === "ready" ? drawn.svg : "",
    phone ? "preview" : "width",
  );
  const expandedSvg = drawn.status === "ready" ? drawn.expandedSvg : null;
  const expand = (): void => {
    if (expandedSvg) openVisualFullscreen({ kind: "mermaid", code, svg: expandedSvg() });
  };
  const label = t("conversation.stream.mermaidFullscreen.diagram", "Diagram");

  const body = (): ReactElement => {
    if (showSource) return <VisualSource code={code} language="text" />;
    if (drawn.status === "loading") return <DiagramLoading />;
    if (drawn.status === "error") return <DiagramError message={drawn.message} code={code} />;
    return (
      <div className="p-3">
        {phone ? (
          <DiagramPhonePreview diagram={diagram} onExpand={expand} />
        ) : (
          <DiagramViewport diagram={diagram} />
        )}
      </div>
    );
  };

  return (
    <CodeBlockShell
      language="mermaid"
      label={label}
      icon={<WorkflowIcon className="size-3" />}
      code={code}
      isDrawn
      className={VISUAL_BLOCK_MARGIN}
      actions={
        <VisualActions
          label={label}
          code={code}
          showingSource={showSource}
          onToggleSource={toggleSource}
          zoom={drawn.status === "ready" && !phone ? diagram.panZoom : undefined}
          onExpand={expandedSvg === null ? undefined : expand}
          buttonClassName="phone:size-11"
        />
      }
    >
      {body()}
    </CodeBlockShell>
  );
});

export default MermaidDiagram;
