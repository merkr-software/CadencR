import type { ReactElement } from "react";
import { DiagramViewport, useDiagram } from "@/components/MermaidDiagramView";
import { FullscreenVisualLayout } from "@/components/visuals/FullscreenVisualLayout";

/** A mermaid diagram full screen, fitted whole in the window. */
export default function FullscreenDiagram({
  svg,
  code,
  label,
  onClose,
}: {
  svg: string;
  code: string;
  label: string;
  onClose: () => void;
}): ReactElement {
  const diagram = useDiagram(svg, "contain");
  return (
    <FullscreenVisualLayout
      label={label}
      code={code}
      sourceLanguage="text"
      zoom={diagram.panZoom}
      padded={false}
      onClose={onClose}
    >
      <DiagramViewport diagram={diagram} fullscreen />
    </FullscreenVisualLayout>
  );
}
