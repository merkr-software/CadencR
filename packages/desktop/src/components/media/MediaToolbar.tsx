import type { ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The sizes an action takes: over a block in a message, or in a viewer's header. */
export type MediaButtonSize = "icon-xs" | "icon-sm";

/**
 * One action on something a message draws (an image, a diagram, a chart, a
 * visual): the same look over the block, in a card's header and full screen.
 */
export function MediaButton({
  label,
  onClick,
  size = "icon-xs",
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  size?: MediaButtonSize;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      variant="ghost"
      size={size}
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn("text-muted-foreground hover:text-foreground", className)}
    >
      {children}
    </Button>
  );
}

/**
 * The actions of a block drawn straight on the transcript. They stand in the
 * room above it (`VISUAL_BLOCK_MARGIN` is as tall as this row), never over
 * what it draws, and show while the block is hovered or an action has the
 * keyboard's focus. The block is `group/media relative`. A `span`, since an
 * image sits in a paragraph.
 */
export function MediaToolbar({ children }: { children: ReactNode }): ReactElement {
  return (
    <span
      data-media-toolbar
      className="absolute right-0 bottom-full z-10 flex items-center gap-0.5 pb-1 opacity-0 transition-opacity group-hover/media:opacity-100 has-[:focus-visible]:opacity-100"
    >
      {children}
    </span>
  );
}
