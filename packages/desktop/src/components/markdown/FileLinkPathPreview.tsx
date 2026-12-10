import type { ReactElement } from "react";
import { FileCodeIcon } from "lucide-react";
import { BreakablePath } from "@/components/BreakablePath";
import { cn } from "@/lib/utils";

/**
 * The path in full, monospace, at the head of a file link's menu: a long path
 * is the one thing the link label hides. The menu's Copy actions copy it.
 */
export function FileLinkPathPreview({
  path,
  className,
}: {
  path: string;
  className?: string;
}): ReactElement {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md bg-muted/60 px-2 py-1.5 font-mono text-xs text-foreground wrap-anywhere",
        className,
      )}
    >
      <FileCodeIcon aria-hidden className="mt-px size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <BreakablePath path={path} />
      </span>
    </div>
  );
}
