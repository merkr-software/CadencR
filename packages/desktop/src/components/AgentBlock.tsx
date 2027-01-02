import { memo, useMemo, type ReactNode } from "react";
import { AgentResultBlock, CodeBlock, TextBlock } from "@/components/AgentTextBlocks";
import { toRelativePath } from "@/lib/utils";
import { displayBlockPreview } from "@/lib/block-content-budget";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isCadencrPlanPresentationTool } from "@/lib/tool-call-parser";
import {
  extractBashCommand,
  extractBashOutput,
  extractBashResultOutput,
  isFileChangeTool,
  isToolCallRunning,
  isToolCallError,
} from "@/lib/tool-adapter";
import { ToolCallBlock } from "@/components/AgentToolCallBlock";
import { MessageIdContext } from "@/components/image-lightbox/conversation-gallery";
import { renderFileChangeBlocks } from "@/components/file-change-block";
import { UserMessageBlock } from "@/components/UserMessageBlock";
import { WidgetActionScope } from "@/components/generative-ui/ConversationUiActionsContext";
import { AgentMessageSender } from "@/components/AgentMessageSender";
import { PrAutopilotSender } from "@/components/pr-autopilot/PrAutopilotSender";
import {
  interruptedToolResultText,
  isAgentSentMessage,
  continuationCause,
  isPrAutopilotMessage,
} from "@/lib/agent-message-origin";
import { toolResultOf } from "@/lib/tool-results";
import { renderGeneratedSessionMessage } from "@/components/session-generated-message";
import { UserMessageActions } from "@/components/agent-session/UserMessageActions";
import { TaskAgentBlock } from "@/components/TaskAgentBlock";
import { SpawnedSessionBlock } from "@/components/SpawnedSessionBlock";
import { isSpawnedSessionCarrier } from "@/lib/spawned-session";
import { VisualArtifactBlock } from "@/components/visuals/VisualArtifactBlock";
import { isVisualArtifactCarrier } from "@/lib/visual-artifact";
import { PlanBlock } from "@/components/PlanBlock";
import { BashBlock } from "@/components/BashBlock";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { TranscriptMarker } from "@/components/agent-session/TranscriptMarker";
import { ToolSummaryBlock } from "@/components/agent-session/ToolSummaryBlock";
import { ErrorBlock } from "@/components/ErrorBlock";
import { RestartResumedDivider } from "@/components/TurnInterruptedMarker";
import { FullContentPreview, type FullContentMode } from "@/components/FullContentPreview";
import { CompactToolLine } from "@/components/agent-session/CompactToolLine";
import { parseToolArgsObject, stringArg } from "@/lib/tool-args";
import {
  isSubagentCarrier,
  semanticSkillPresentation,
  shouldHideToolCall,
} from "@/lib/tool-display-policy";
import { verbosityControlsCollapse, type AgentVerbosityMode } from "@/lib/agent-verbosity";
import { blockMessageDbId } from "@/stores/ws-message-identity";
import type { SessionReplyEnvelope } from "@/lib/session-reply";
import {
  rendersStandaloneToolResult,
  rendersToolCall,
  shouldGateFullContent,
} from "@/lib/agent-block-content";
import type { AgentBlockData } from "@/types/agent-block";

interface AgentBlockProps {
  block: AgentBlockData;
  isStreaming?: boolean;
  /** A streaming text block that opens the reply: its first chunk skips the fade. */
  revealFirstChunk?: boolean;
  basePath?: string;
  /** Map of toolUseId → tool_result block for inlining results into tool_call blocks */
  toolResultMap?: Map<string, AgentBlockData>;
  verbosityMode?: AgentVerbosityMode;
  isCollapsedByPolicy?: boolean;
  onExpandedChange?: (next: boolean) => void;
  sessionReply?: SessionReplyEnvelope | null;
  /** `preview`: a truncated wire preview, drawn without copy/retry actions. */
  contentMode?: "normal" | "preview" | "loaded-full";
}

export const AgentBlock = memo(function AgentBlock(props: AgentBlockProps) {
  return (
    <WidgetActionScope block={props.block}>
      <MessageIdContext.Provider value={blockMessageDbId(props.block)}>
        <AgentBlockBody {...props} />
      </MessageIdContext.Provider>
    </WidgetActionScope>
  );
});

function AgentBlockBody({
  block,
  isStreaming,
  revealFirstChunk,
  basePath,
  toolResultMap,
  verbosityMode = "maximal",
  isCollapsedByPolicy = false,
  onExpandedChange,
  sessionReply,
  contentMode = "normal",
}: AgentBlockProps) {
  const loadedFullContent = contentMode === "loaded-full";
  const actions = contentMode !== "preview";
  // Cache the rendered markdown tree for STABLE blocks (keyed by block id) so
  // a row scrolling back reuses it across mounts. The actively streaming block is
  // deliberately NOT cached: its content changes every batch, so caching each
  // partial snapshot would churn the LRU with entries never read again. Its
  // re-parse is instead bounded by `useStreamingMarkdownReveal` in the leaf
  // block, and the component-level `useMemo` already skips re-parsing on
  // content-preserving re-renders (size measure passes, resizes).
  const markdownCacheKey = isStreaming ? undefined : block.id;
  // `controlledExpanded` is the value threaded into the auto-collapsible
  // child blocks (Bash, file-change tools, thinking). `undefined` lets each
  // block keep its own internal state (Maximal / Compact modes); a boolean
  // takes over and the parent owns the fold (Auto-collapse / Collapsed).
  const controlledExpanded = verbosityControlsCollapse(verbosityMode)
    ? !isCollapsedByPolicy
    : undefined;
  if (shouldGateFullContent(block)) {
    return (
      <TruncatedAgentBlock
        block={block}
        isStreaming={isStreaming}
        basePath={basePath}
        toolResultMap={toolResultMap}
        verbosityMode={verbosityMode}
        isCollapsedByPolicy={isCollapsedByPolicy}
        onExpandedChange={onExpandedChange}
        sessionReply={sessionReply}
      />
    );
  }
  switch (block.type) {
    case "text":
      return (
        <TextBlock
          content={block.content}
          cacheKey={markdownCacheKey}
          isStreaming={isStreaming}
          revealFirstChunk={revealFirstChunk}
          blockId={block.id}
          streamStartedAt={block.createdAt}
          disableCache={loadedFullContent}
          actions={actions}
        />
      );
    case "code":
      return <CodeBlock content={block.content} language={block.language} />;
    case "tool_call":
      return (
        <ToolCallContent
          block={block}
          basePath={basePath}
          toolResultMap={toolResultMap}
          controlledExpanded={controlledExpanded}
          onExpandedChange={onExpandedChange}
          compact={verbosityMode === "compact"}
        />
      );
    case "tool_result":
      return rendersStandaloneToolResult(block) ? (
        <ToolResultContent block={block} actions={actions} />
      ) : null;
    case "thinking":
      return (
        <ThinkingBlock
          content={block.content}
          cacheKey={markdownCacheKey}
          isStreaming={isStreaming}
          blockId={block.id}
          streamStartedAt={block.createdAt}
          expanded={controlledExpanded}
          onExpandedChange={onExpandedChange}
          disableCache={loadedFullContent}
        />
      );
    case "user_message":
      return <UserMessageContent block={block} sessionReply={sessionReply} actions={actions} />;
    case "tool_summary":
      return (
        <ToolSummaryBlock
          childBlocks={block.childBlocks}
          basePath={basePath}
          toolResultMap={toolResultMap}
          verbosityMode={verbosityMode}
        />
      );
    case "compact_divider":
    case "clear_divider":
    case "turn_interrupted":
    case "error":
      return <TranscriptMarker block={block} />;
    default:
      return null;
  }
}

/** Prose past this sits under the preview mask anyway; parsing it only costs. */
const PROSE_PREVIEW_CHARS = 16 * 1024;

/** A bounded wire preview: its own renderer on the preview, the rest on demand. */
function TruncatedAgentBlock(props: Omit<AgentBlockProps, "contentMode">) {
  const { block, verbosityMode = "maximal", isCollapsedByPolicy = false } = props;
  return (
    <FullContentPreview
      preview={block.content}
      messageId={blockMessageDbId(block) ?? undefined}
      fullBytes={block.fullContentBytes}
      // A card the policy folded shows nothing a "Show all" would change.
      hideLine={verbosityControlsCollapse(verbosityMode) && isCollapsedByPolicy}
    >
      {(content, mode) => <TruncatedBlockBody {...props} content={content} mode={mode} />}
    </FullContentPreview>
  );
}

function TruncatedBlockBody({
  content,
  mode,
  ...props
}: Omit<AgentBlockProps, "contentMode"> & { content: string; mode: FullContentMode }) {
  const { block, basePath } = props;
  const shown = useMemo<AgentBlockData>(() => {
    if (mode === "full") {
      const toolArgs = block.type === "tool_call" ? content : block.toolArgs;
      return { ...block, content, toolArgs, truncatedContent: false };
    }
    const prose = block.type === "text" || block.type === "thinking";
    const preview = displayBlockPreview(block);
    return {
      ...block,
      content: prose ? sliceUtf16(preview, PROSE_PREVIEW_CHARS) : preview,
      toolArgs: block.toolArgs === block.content ? preview : block.toolArgs,
      truncatedContent: false,
    };
  }, [block, content, mode]);
  // A cut edit would draw a wrong diff: its preview is the name only.
  if (mode === "preview" && block.type === "tool_call" && isFileChangeTool(block.toolName)) {
    return <CompactToolLine block={block} basePath={basePath} />;
  }
  return (
    <AgentBlock
      {...props}
      block={shown}
      isStreaming={mode === "preview" && props.isStreaming}
      contentMode={mode === "full" ? "loaded-full" : "preview"}
    />
  );
}

/** `slice` without leaving a lone high surrogate at the cut. */
function sliceUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

interface ToolCallContentProps {
  block: AgentBlockData;
  basePath?: string;
  toolResultMap?: Map<string, AgentBlockData>;
  controlledExpanded?: boolean;
  onExpandedChange?: (next: boolean) => void;
  /** Compact flow: sub-agents keep one line until opened. */
  compact?: boolean;
}

function ToolCallContent({
  block,
  basePath,
  toolResultMap,
  controlledExpanded,
  onExpandedChange,
  compact,
}: ToolCallContentProps): ReactNode {
  const { t } = useUiTranslation();
  if (!rendersToolCall(block)) return null;
  const skill = semanticSkillPresentation(block.toolName, block.toolArgs);
  if (skill) return <ToolCallBlock name="Skill" skill args={skill.args} basePath={basePath} />;
  if (isSubagentCarrier(block)) {
    return <TaskAgentBlock block={block} basePath={basePath} compact={compact} />;
  }
  const result = toolResultOf(toolResultMap, block);
  if (isSpawnedSessionCarrier(block))
    return <SpawnedSessionBlock block={block} result={result} basePath={basePath} />;
  if (isVisualArtifactCarrier(block))
    return <VisualArtifactBlock block={block} result={result} basePath={basePath} />;
  if (
    block.toolName === "ExitPlanMode" ||
    (isPlanPresentationTool(block.toolName) && hasAttachedPlanContent(block.toolArgs))
  ) {
    return <PlanBlock args={block.toolArgs} approvalStatus={block.planApprovalStatus} />;
  }
  const interruption = result ? interruptedToolResultText(result, t) : undefined;
  if (block.toolName === "Bash") {
    return (
      <BashToolCallContent
        block={block}
        result={result}
        interruption={interruption}
        basePath={basePath}
        controlledExpanded={controlledExpanded}
        onExpandedChange={onExpandedChange}
      />
    );
  }
  if (isFileChangeTool(block.toolName)) {
    const fileChangeBlocks = renderFileChangeBlocks(
      block.toolName,
      block.toolArgs,
      basePath,
      controlledExpanded,
      onExpandedChange,
    );
    // Same outer margin as the stream's other cards (Bash, thinking, tools).
    if (fileChangeBlocks) return <div className="my-1">{fileChangeBlocks}</div>;
  }
  // A failed call shows its result's message (a Read of a missing file); a
  // successful one keeps its result folded away.
  return (
    <ToolCallBlock
      name={block.toolName}
      args={block.toolArgs}
      basePath={basePath}
      error={result?.isError ? (interruption ?? displayBlockPreview(result)) : undefined}
    />
  );
}

function BashToolCallContent({
  block,
  result,
  interruption,
  basePath,
  controlledExpanded,
  onExpandedChange,
}: Omit<ToolCallContentProps, "toolResultMap" | "compact"> & {
  result?: AgentBlockData;
  interruption?: string;
}): ReactNode {
  const outputBlock = result ?? block;
  const resultOutput =
    interruption ?? (result ? extractBashResultOutput(result.content) : undefined);
  const rawCommand = extractBashCommand(block.toolArgs);
  return (
    <BashBlock
      command={rawCommand ? toRelativePath(rawCommand, basePath) : rawCommand}
      content={resultOutput ?? extractBashOutput(block.toolArgs)}
      previewContent={
        result && resultOutput === result.content ? displayBlockPreview(result) : undefined
      }
      running={!result && isToolCallRunning(block.toolArgs)}
      isError={result?.isError ?? isToolCallError(block.toolArgs)}
      messageId={blockMessageDbId(outputBlock) ?? undefined}
      truncatedContent={outputBlock.truncatedContent === true}
      expanded={controlledExpanded}
      onExpandedChange={onExpandedChange}
    />
  );
}

function ToolResultContent({
  block,
  actions,
}: {
  block: AgentBlockData;
  actions: boolean;
}): ReactNode {
  const { t } = useUiTranslation();
  const content = interruptedToolResultText(block, t) ?? block.content;
  if (block.isError && shouldHideToolCall(block.sourceToolName)) {
    return <ErrorBlock content={content} />;
  }
  return <AgentResultBlock content={content} actions={actions} />;
}

function UserMessageContent({
  block,
  sessionReply,
  actions,
}: {
  block: AgentBlockData;
  sessionReply?: SessionReplyEnvelope | null;
  /** Off for a truncated preview: Retry would resend it without its images. */
  actions: boolean;
}): ReactNode {
  const continuation = continuationCause(block);
  if (continuation) return <RestartResumedDivider cause={continuation} sentAt={block.createdAt} />;
  const generated = renderGeneratedSessionMessage(block.content, block.origin, sessionReply);
  if (generated) return generated;
  return (
    <UserMessageBlock
      content={block.content}
      senderTab={senderTab(block)}
      deliveryState={block.promptDeliveryState}
      renderActions={
        actions
          ? (bubbleRef) => <UserMessageActions block={block} bubbleRef={bubbleRef} />
          : undefined
      }
    />
  );
}

/** Who wrote the message, when it is not the person. */
function senderTab(block: AgentBlockData): ReactNode {
  if (isPrAutopilotMessage(block)) return <PrAutopilotSender sentAt={block.createdAt} />;
  if (!isAgentSentMessage(block)) return undefined;
  return <AgentMessageSender origin={block.origin} sentAt={block.createdAt} />;
}

function isPlanPresentationTool(toolName: string | undefined): boolean {
  return toolName === "ExitPlanMode" || isCadencrPlanPresentationTool(toolName);
}

function hasAttachedPlanContent(args: string | undefined): boolean {
  return !!stringArg(parseToolArgsObject(args), "plan");
}
