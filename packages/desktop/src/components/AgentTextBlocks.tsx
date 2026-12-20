import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Markdown } from "@/components/Markdown";
import { CodeBlockHeader } from "@/components/CodeBlockHeader";
import { useCodeBlockActions } from "@/components/CodeBlockActionsContext";
import { CopyAsMenu } from "@/components/agent-session/CopyAsMenu";
import { MessageActionsMenu } from "@/components/agent-session/MessageActionsMenu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useStreamingMarkdownReveal } from "@/hooks/useStreamingMarkdownReveal";
import { copyAs } from "@/lib/markdown-export";
import { subagentResultText } from "@/lib/subagents/subagent-report";

/** Render the final text output from an Agent/Task tool_result (JSON content blocks). */
export function AgentResultBlock({
  content,
  actions = true,
}: {
  content: string;
  actions?: boolean;
}) {
  const text = useMemo(() => subagentResultText(content), [content]);
  if (!text) return null;
  return <TextBlock content={text} actions={actions} />;
}

export const TextBlock = memo(function TextBlock({
  content,
  cacheKey,
  isStreaming,
  revealFirstChunk,
  blockId,
  streamStartedAt,
  disableCache,
  actions = true,
}: {
  content: string;
  cacheKey?: string;
  isStreaming?: boolean;
  /** This block opens the reply: its first streamed chunk skips the fade. */
  revealFirstChunk?: boolean;
  /** The block's id and when it started streaming: a burst it first mounts with is revealed from the start. */
  blockId?: string;
  streamStartedAt?: string;
  disableCache?: boolean;
  /** Off for a truncated preview: copying it would copy cut content. */
  actions?: boolean;
}) {
  const { t } = useUiTranslation();
  const [copied, setCopied] = useState(false);
  const phone = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useLatestRef(content);
  // Throttle re-parse of the actively streaming block and pace the bursts it
  // receives; copy always uses the full latest content.
  const reveal = useStreamingMarkdownReveal(content, !!isStreaming, {
    blockId,
    startedAt: streamStartedAt,
  });

  const handleCopy = useCallback(() => {
    void copyAs("markdown", content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [content]);

  return (
    <div className="group/textblock relative" ref={rootRef}>
      <Markdown
        content={reveal.text}
        cacheKey={cacheKey}
        isStreaming={reveal.live}
        instantFirstChunk={revealFirstChunk}
        disableCache={disableCache}
      />
      {actions && phone && (
        <MessageActionsMenu
          contentRef={contentRef}
          sourceRef={rootRef}
          copyAsFormats={!reveal.live}
          side="start"
        />
      )}
      {actions && !phone && (
        <div className="stream-hover-actions left-0 flex items-center gap-1 opacity-0 group-hover/textblock:opacity-100 transition-colors">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground/70 hover:bg-accent hover:text-foreground transition-colors"
            title={t("conversation.stream.agentTextBlocks.copyToClipboard", "Copy to clipboard")}
          >
            {copied ? (
              <>
                <CheckIcon className="size-3 text-green-400" />
                <span className="text-green-400">
                  {t("conversation.stream.agentTextBlocks.copied", "Copied")}
                </span>
              </>
            ) : (
              <>
                <CopyIcon className="size-3" />
                <span>{t("conversation.stream.agentTextBlocks.copy", "Copy")}</span>
              </>
            )}
          </button>
          {!reveal.live && <CopyAsMenu content={content} sourceRef={rootRef} />}
        </div>
      )}
    </div>
  );
});

const SHELL_LANGUAGES = new Set(["bash", "sh", "zsh", "shell", "console", "terminal"]);

export function CodeBlock({ content, language }: { content: string; language?: string }) {
  const { sendToTerminal } = useCodeBlockActions();
  const isShell = !!language && SHELL_LANGUAGES.has(language);

  return (
    <div
      data-code-block={language ?? "text"}
      data-season-surface="code"
      className="my-1 rounded-md border border-border bg-muted/50 overflow-hidden group/codeblock"
    >
      {language && (
        <CodeBlockHeader
          language={language}
          code={content}
          showTerminalButton={isShell && !!sendToTerminal}
          onSendToTerminal={sendToTerminal}
        />
      )}
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed">
        <code>{content}</code>
      </pre>
    </div>
  );
}
