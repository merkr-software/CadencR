import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import "./thinking-glow.css";

interface ThinkingLabelProps {
  label: string;
  /** Glows while the agent is at it. */
  live?: boolean;
  className?: string;
}

/**
 * The name of a step, glowing while it is `live`: copies of the label's shadow
 * whose opacities breathe (thinking-glow.css says why). They are drawn from an
 * attribute, so the word is there once for a search, a copy and a screen reader.
 */
export function ThinkingLabel({ label, live, className }: ThinkingLabelProps): ReactElement {
  return (
    <span className={cn(className, live && "thinking-glow")}>
      {label}
      {live && (
        <>
          <span aria-hidden className="thinking-halo" data-text={label} />
          <span aria-hidden className="thinking-halo" data-text={label} />
        </>
      )}
    </span>
  );
}
