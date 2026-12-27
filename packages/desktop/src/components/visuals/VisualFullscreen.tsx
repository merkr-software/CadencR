import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import { FullscreenDialog } from "@/components/FullscreenDialog";
import { lazyChunk } from "@/components/lazy/lazy-chunk";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { FullscreenVisualLayout } from "@/components/visuals/FullscreenVisualLayout";
import { useVisualFullscreenStore, type FullscreenVisual } from "@/stores/visual-fullscreen-store";

const FullscreenDiagram = lazyChunk(() =>
  import("@/components/visuals/FullscreenDiagram").then((module) => module.default),
);
const VegaLiteChart = lazyChunk(() =>
  import("@/components/visuals/VegaLiteChart").then((module) => module.default),
);
const HtmlVisual = lazyChunk(() =>
  import("@/components/visuals/HtmlVisual").then((module) => module.default),
);

function visualLabel(t: UiTranslator, kind: FullscreenVisual["kind"]): string {
  return {
    mermaid: t("conversation.stream.mermaidFullscreen.diagram", "Diagram"),
    "vega-lite": t("conversation.stream.visual.chart", "Chart"),
    "cadencr-html": t("conversation.stream.visual.visual", "Visual"),
  }[kind];
}

/**
 * The app's single full-screen view of what a message draws (a mermaid
 * diagram, a `vega-lite` chart, a `cadencr-html` visual), mounted once beside
 * `ImageLightboxHost`.
 */
export function VisualFullscreenHost(): ReactElement {
  const { t } = useUiTranslation();
  const visual = useVisualFullscreenStore((s) => s.visual);
  const close = useVisualFullscreenStore((s) => s.close);
  const label = visualLabel(t, visual?.kind ?? "cadencr-html");
  return (
    <FullscreenDialog open={visual !== null} onClose={close} title={label}>
      {visual !== null && (
        <VisualFullscreenContent
          key={`${visual.kind}\n${visual.code}`}
          visual={visual}
          label={label}
          onClose={close}
        />
      )}
    </FullscreenDialog>
  );
}

function VisualFullscreenContent({
  visual,
  label,
  onClose,
}: {
  visual: FullscreenVisual;
  label: string;
  onClose: () => void;
}): ReactElement {
  if (visual.kind === "mermaid") {
    // The diagram draws its own header: until it loads, only this can close.
    return (
      <LazyBoundary label={label} variant="overlay" onDismiss={onClose}>
        <FullscreenDiagram svg={visual.svg} code={visual.code} label={label} onClose={onClose} />
      </LazyBoundary>
    );
  }
  return (
    <FullscreenVisualLayout
      label={label}
      code={visual.code}
      sourceLanguage={visual.kind === "vega-lite" ? "json" : "html"}
      onClose={onClose}
    >
      <LazyBoundary label={label}>
        {visual.kind === "vega-lite" ? (
          <VegaLiteChart code={visual.code} variant="fullscreen" />
        ) : (
          <HtmlVisual
            code={visual.code}
            variant="fullscreen"
            onEscape={onClose}
            actions={visual.actions}
          />
        )}
      </LazyBoundary>
    </FullscreenVisualLayout>
  );
}
