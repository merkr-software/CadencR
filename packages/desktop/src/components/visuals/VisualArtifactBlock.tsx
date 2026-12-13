import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useEffect, type ReactElement } from "react";
import { ToolCallBlock } from "@/components/AgentToolCallBlock";
import { useAgentSessionContext } from "@/components/agent-session/agent-session-context";
import { useIsSupersededVisual } from "@/components/visuals/visual-carrier-index";
import { loadHtmlVisual } from "@/components/visuals/visual-loaders";
import {
  SupersededVisualLine,
  VisualArtifactVersion,
} from "@/components/visuals/VisualArtifactVersion";
import { VisualLoading } from "@/components/visuals/VisualStatus";
import { visualArtifactOf } from "@/lib/visual-artifact";
import { useFeatureStatus } from "@/stores/session-status-selectors";
import type { AgentBlockData } from "@/types/agent-block";

interface VisualArtifactBlockProps {
  /** The `project_visual_create` / `project_visual_edit` call. */
  block: AgentBlockData;
  /** Its tool result, once the service answered. */
  result?: AgentBlockData;
  basePath?: string;
}

/**
 * A version of a visual artifact, drawn exactly as a reply's ` ```cadencr-html `
 * fence: the same loader while the agent writes it, then the same visual. The
 * version comes from the call's result and its HTML from the service, never
 * from the call's arguments. An older version of the same visual folds to one
 * line; a failed call stays an ordinary MCP tool line.
 */
export const VisualArtifactBlock = memo(function VisualArtifactBlock({
  block,
  result,
  basePath,
}: VisualArtifactBlockProps): ReactElement {
  const superseded = useIsSupersededVisual(block.toolUseId);
  if (!result) return <UnansweredVisual block={block} basePath={basePath} />;
  const artifact = visualArtifactOf(result);
  // A call that made no version (an edit whose text did not match) reads like
  // any other MCP call: its plain tool line.
  if (!artifact) {
    return <ToolCallBlock name={block.toolName} args={block.toolArgs} basePath={basePath} />;
  }
  if (superseded) return <SupersededVisualLine artifact={artifact} />;
  return <VisualArtifactVersion visualId={artifact.visualId} version={artifact.version} />;
});

/**
 * No answer yet: the agent is still writing the visual, as a fence streams.
 * Its renderer loads meanwhile, so the visual paints as soon as it lands. A
 * conversation at rest with no answer ended without one: an ordinary line.
 */
function UnansweredVisual({ block, basePath }: Omit<VisualArtifactBlockProps, "result">) {
  const { t } = useUiTranslation();
  const { featureId } = useAgentSessionContext();
  const { status } = useFeatureStatus(featureId);
  const stopped = featureId !== null && status === "idle";
  useEffect(() => {
    if (!stopped) void loadHtmlVisual();
  }, [stopped]);
  if (stopped)
    return <ToolCallBlock name={block.toolName} args={block.toolArgs} basePath={basePath} />;
  return <VisualLoading label={t("conversation.stream.visual.writingHtml", "Writing visual…")} />;
}
