import { AlertTriangleIcon, Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Room above and below everything a message draws (an image, a diagram, a
 * chart, a visual, an interactive UI): it stands clear of the prose around it
 * even when its content runs to its edges, and its actions fit in the room
 * above it (`MediaToolbar`, 28px) instead of over it. Its loader keeps the
 * same room, so nothing moves as it paints.
 */
export const VISUAL_BLOCK_MARGIN = "my-7";

interface VisualLoadingProps {
  /** What is happening right now: "Writing chart…", "Loading d3…". */
  label: string;
  detail?: string;
  /** Cover the (still blank) visual instead of standing in for it. */
  overlay?: boolean;
  /** The height the visual had last time (`rememberedHeight`): its place is held at once. */
  height?: number;
}

/**
 * Holds a visual's place until it has painted and says which step it is at,
 * since visuals have no frame of their own to show that something is coming.
 */
export function VisualLoading({ label, detail, overlay = false, height }: VisualLoadingProps) {
  return (
    <div
      role="status"
      className={cn(
        "flex items-center justify-center gap-2 rounded-md bg-muted/40 px-3 text-xs text-muted-foreground",
        height === undefined && "min-h-24",
        overlay ? "absolute inset-0" : VISUAL_BLOCK_MARGIN,
      )}
      style={height === undefined ? undefined : { height }}
    >
      <Loader2Icon className="size-3 shrink-0 animate-spin" />
      <span>{label}</span>
      {detail && <span className="text-muted-foreground/70">· {detail}</span>}
    </div>
  );
}

/** A failure notice above a visual (or its source). */
export function VisualError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="my-1 flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
    >
      <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}
