import { useCallback, useState, type ReactNode } from "react";
import { Maximize2Icon } from "lucide-react";
import { CodeBlockShell } from "@/components/CodeBlockShell";
import { HighlightedCode } from "@/components/markdown/HighlightedCode";
import { isLargeCodeBlock, LargeCodeBlock } from "@/components/markdown/LargeCodeBlock";
import { MediaButton, MediaToolbar } from "@/components/media/MediaToolbar";
import { VisualActions } from "@/components/visuals/VisualActions";
import { VISUAL_BLOCK_MARGIN } from "@/components/visuals/VisualStatus";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

interface VisualFenceInfo {
  /** What the rendered view is called: "Chart", "Visual". */
  label: string;
  icon: ReactNode;
  code: string;
  /** Highlighting for the source view. */
  sourceLanguage: string;
}

/** A rendered fence's body, highlighted in `language`. */
export function VisualSource({ code, language }: { code: string; language: string }) {
  return (
    <pre className="overflow-x-auto p-3 text-xs leading-relaxed">
      <HighlightedCode language={language} code={code} />
    </pre>
  );
}

/** The fence as a code block (virtualized when large), with `actions` as its header's. */
export function VisualSourceBlock({
  label,
  icon,
  code,
  sourceLanguage,
  actions,
}: VisualFenceInfo & { actions?: ReactNode }) {
  if (isLargeCodeBlock(code)) {
    return (
      <LargeCodeBlock
        language={label}
        icon={icon}
        code={code}
        showTerminalButton={false}
        actions={actions}
        className={VISUAL_BLOCK_MARGIN}
      />
    );
  }
  return (
    <CodeBlockShell
      language={label}
      icon={icon}
      code={code}
      actions={actions}
      className={VISUAL_BLOCK_MARGIN}
    >
      <VisualSource code={code} language={sourceLanguage} />
    </CodeBlockShell>
  );
}

/**
 * A rendered visual sits straight on the transcript, without a code-block
 * frame: its actions stand in the room above it (`MediaToolbar`), and "View
 * source" swaps it for the fence as a code block with the same actions. The
 * phone layout keeps Full screen alone there, where the others are 44px.
 */
export function VisualChrome({
  children,
  onExpand,
  ...fence
}: VisualFenceInfo & { children: ReactNode; onExpand?: () => void }) {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const [showSource, setShowSource] = useState(false);
  const toggleSource = useCallback(() => setShowSource((shown) => !shown), []);
  const actions = (
    <VisualActions
      label={fence.label}
      code={fence.code}
      showingSource={showSource}
      onToggleSource={toggleSource}
      onExpand={onExpand}
      buttonClassName="phone:size-11"
    />
  );

  if (showSource) return <VisualSourceBlock {...fence} actions={actions} />;

  return (
    <div data-visual className={cn("group/media relative", VISUAL_BLOCK_MARGIN)}>
      <MediaToolbar>
        {!phone
          ? actions
          : onExpand && (
              <MediaButton
                label={t("conversation.stream.visualChrome.fullScreen", "Full screen")}
                onClick={onExpand}
                className="hit-area"
              >
                <Maximize2Icon />
              </MediaButton>
            )}
      </MediaToolbar>
      {children}
    </div>
  );
}
