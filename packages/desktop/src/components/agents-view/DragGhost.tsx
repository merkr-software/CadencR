import type { ReactElement, Ref } from "react";
import type { Feature } from "@/api/generated";
import { ProjectBadge } from "@/components/ProjectBadge";

/** The dragged agent, under the pointer (`usePointerDrag` places it). */
export function DragGhost({
  ref,
  feature,
}: {
  ref: Ref<HTMLDivElement>;
  feature: Feature;
}): ReactElement {
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 z-50 flex max-w-64 items-center gap-2 rounded-md border border-primary/60 bg-popover px-2.5 py-1.5 text-xs font-medium text-popover-foreground shadow-lg"
    >
      <ProjectBadge projectId={feature.project_id} size="xs" />
      <span className="truncate">{feature.title}</span>
    </div>
  );
}
