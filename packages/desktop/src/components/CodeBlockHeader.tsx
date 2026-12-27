import { useUiTranslation } from "@/lib/i18n/ui";
import { useState, useCallback, type ReactNode } from "react";
import { CodeIcon, CopyIcon, CheckIcon, TerminalIcon } from "lucide-react";
import { CODE_BLOCK_HEADER_CLASS, HEADER_BUTTON_CLASS } from "@/components/markdown/shared/classes";

interface CodeBlockHeaderProps {
  language: string;
  /** Replaces the code glyph in front of the label. */
  icon?: ReactNode;
  code: string;
  showTerminalButton?: boolean;
  onSendToTerminal?: (command: string) => void;
  /** Extra actions rendered in the header's action row, before the copy button. */
  leadingActions?: ReactNode;
  /** Replaces the whole action row, the copy button included. */
  actions?: ReactNode;
}

export function CodeBlockHeader({ language, icon, actions, ...codeActions }: CodeBlockHeaderProps) {
  return (
    <div className={CODE_BLOCK_HEADER_CLASS}>
      {icon ?? <CodeIcon className="size-3" />}
      <span className="min-w-0 flex-1 truncate">{language}</span>
      <div className="flex items-center gap-0.5">{actions ?? <CodeActions {...codeActions} />}</div>
    </div>
  );
}

function CodeActions({
  code,
  showTerminalButton,
  onSendToTerminal,
  leadingActions,
}: Omit<CodeBlockHeaderProps, "language" | "icon" | "actions">) {
  const { t } = useUiTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [code]);

  const handleSendToTerminal = useCallback(() => {
    // Write the command followed by newline to execute it
    onSendToTerminal?.(code + "\n");
  }, [code, onSendToTerminal]);

  return (
    <>
      {leadingActions}
      {showTerminalButton && (
        <button
          type="button"
          onClick={handleSendToTerminal}
          className={HEADER_BUTTON_CLASS}
          title={t("conversation.stream.codeBlockHeader.runInTerminal", "Run in terminal")}
        >
          <TerminalIcon className="size-3" />
          <span>{t("conversation.stream.codeBlockHeader.run", "Run")}</span>
        </button>
      )}
      <button
        type="button"
        onClick={handleCopy}
        className={HEADER_BUTTON_CLASS}
        title={t("conversation.stream.codeBlockHeader.copyToClipboard", "Copy to clipboard")}
      >
        {copied ? (
          <>
            <CheckIcon className="size-3 text-green-400" />
            <span className="text-green-400">
              {t("conversation.stream.codeBlockHeader.copied", "Copied")}
            </span>
          </>
        ) : (
          <>
            <CopyIcon className="size-3" />
            <span>{t("conversation.stream.codeBlockHeader.copy", "Copy")}</span>
          </>
        )}
      </button>
    </>
  );
}
