import type { ReactNode } from "react";
import { CodeBlockHeader } from "@/components/CodeBlockHeader";
import { CODE_BLOCK_CLASS } from "@/components/markdown/shared/classes";
import { cn } from "@/lib/utils";

interface CodeBlockShellProps {
  language: string;
  icon?: ReactNode;
  code: string;
  showTerminalButton?: boolean;
  onSendToTerminal?: (command: string) => void;
  /** Extra actions rendered in the header's action row, before the copy button. */
  leadingActions?: ReactNode;
  /** Replaces the header's whole action row, the copy button included. */
  actions?: ReactNode;
  /** What the header calls the block, when not by its language. */
  label?: string;
  className?: string;
  /** The body is a drawing of the code: a copied selection takes the code from the card. */
  isDrawn?: boolean;
  children: ReactNode;
}

/** Bordered card + header chrome shared by code blocks and mermaid diagrams. */
export function CodeBlockShell({
  children,
  isDrawn = false,
  label,
  className,
  ...header
}: CodeBlockShellProps) {
  return (
    <div
      data-code-block={header.language}
      data-drawn-code={isDrawn ? header.code : undefined}
      data-season-surface="code"
      className={cn(CODE_BLOCK_CLASS, className)}
    >
      <CodeBlockHeader {...header} language={label ?? header.language} />
      {children}
    </div>
  );
}
