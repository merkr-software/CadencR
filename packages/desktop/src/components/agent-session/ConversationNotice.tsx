import type { ComponentType, ReactElement, ReactNode } from "react";
import { X, type LucideProps } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ConversationNoticeDismiss {
  onDismiss: () => void;
  /** The close button's accessible name and tooltip. */
  label: string;
}

/**
 * A notice about the whole conversation, outside the virtualized transcript:
 * a yellow-toned card with a glyph, a title and a muted explanation, and an
 * optional ghost close.
 */
export function ConversationNotice({
  icon: Icon,
  title,
  children,
  role,
  dismiss,
}: {
  icon: ComponentType<LucideProps>;
  title: ReactNode;
  children: ReactNode;
  role: "note" | "alert";
  dismiss?: ConversationNoticeDismiss;
}): ReactElement {
  return (
    <div
      role={role}
      className={cn(
        "mx-4 mt-2 flex shrink-0 items-start gap-2 rounded-md border border-(--acc-yellow)/30 bg-(--acc-yellow)/10 py-2 text-xs text-foreground",
        dismiss ? "pr-1.5 pl-3" : "px-3",
      )}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0 text-(--acc-yellow)" aria-hidden />
      <div className="min-w-0 flex-1">
        <span className="font-medium">{title}</span>
        <p className="mt-0.5 text-muted-foreground">{children}</p>
      </div>
      {dismiss && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={dismiss.onDismiss}
          aria-label={dismiss.label}
          title={dismiss.label}
          className="text-muted-foreground hover:text-foreground phone:hit-area"
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}
