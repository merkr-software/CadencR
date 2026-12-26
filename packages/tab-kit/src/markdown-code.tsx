import { useEffect, useMemo, useState, type ReactElement } from "react";
import { CheckIcon, CodeIcon, CopyIcon } from "lucide-react";
import type { Components } from "streamdown";
import { highlightCode } from "@/components/markdown/highlight-cache";
import {
  CODE_BLOCK_BODY_CLASS,
  CODE_BLOCK_CLASS,
  CODE_BLOCK_HEADER_CLASS,
  HEADER_BUTTON_CLASS,
  INLINE_CODE_CLASS,
} from "@/components/markdown/shared/classes";
import { extractText, fenceOf } from "@/components/markdown/shared/prose";

/** Longer code stays in one color: a pasted log is not worth a freeze. */
const MAX_HIGHLIGHTED_LENGTH = 20_000;
const COPIED_MS = 1_500;

export const MarkdownCode: NonNullable<Components["code"]> = ({
  className,
  children,
  node,
  ...props
}) => {
  const block = fenceOf(className, node);
  if (block) {
    return <CodeBlock language={block.language} code={extractText(children).replace(/\n$/, "")} />;
  }
  return (
    <code className={INLINE_CODE_CLASS} {...props}>
      {children}
    </code>
  );
};

function CodeBlock({ language, code }: { language: string; code: string }): ReactElement {
  const highlighted = useMemo(
    () => (code.length > MAX_HIGHLIGHTED_LENGTH ? null : highlightCode(language, code)),
    [code, language],
  );
  return (
    <div className={CODE_BLOCK_CLASS}>
      <div className={CODE_BLOCK_HEADER_CLASS}>
        <CodeIcon className="size-3" aria-hidden />
        <span className="flex-1">{language}</span>
        <CopyButton text={code} />
      </div>
      <pre className={CODE_BLOCK_BODY_CLASS}>
        <code className="hljs">{highlighted ?? code}</code>
      </pre>
    </div>
  );
}

const COPY_STATES = {
  idle: { icon: CopyIcon, label: "Copy" },
  copied: { icon: CheckIcon, label: "Copied" },
  failed: { icon: CopyIcon, label: "Could not copy" },
} as const;

function CopyButton({ text }: { text: string }): ReactElement {
  const [state, setState] = useState<keyof typeof COPY_STATES>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const { icon: Icon, label } = COPY_STATES[state];
  return (
    <button
      type="button"
      title="Copy to clipboard"
      className={HEADER_BUTTON_CLASS}
      onClick={() => setState(copyText(text) ? "copied" : "failed")}
    >
      <Icon className="size-3" aria-hidden />
      <span aria-live="polite">{label}</span>
    </button>
  );
}

/**
 * The host grants a tab no permission, `navigator.clipboard` included. The older
 * command needs none, only the click it answers.
 */
function copyText(text: string): boolean {
  let copied = false;
  const fill = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    copied = true;
  };
  document.addEventListener("copy", fill, { once: true });
  const ran = document.execCommand("copy");
  document.removeEventListener("copy", fill);
  return ran && copied;
}
