import { memo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { HintTooltip } from "@/components/HintTooltip";
import { ProjectBadge } from "@/components/ProjectBadge";
import { navigateToConversation } from "@/lib/conversation-route";
import { cn } from "@/lib/utils";

/** Memoized on its text: a measure changes every row's figures, never this. */
export const ConversationLink = memo(function ConversationLink({
  featureId,
  projectId,
  title,
  projectName,
  titleOnly = false,
  className,
}: {
  featureId: number;
  projectId: number;
  title: string;
  projectName: string;
  /** The project is written next to the link instead. */
  titleOnly?: boolean;
  className?: string;
}): ReactElement {
  const navigate = useNavigate();
  return (
    <HintTooltip hint={`${title} · ${projectName}`} align="start">
      <button
        type="button"
        onClick={() =>
          navigateToConversation(navigate, projectId, featureId, { featureKnown: true })
        }
        className={cn(
          "flex max-w-full items-center gap-1.5 rounded-sm text-left outline-none phone:hit-area hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-control-focus-ring",
          className,
        )}
      >
        {!titleOnly && (
          <span className="grid size-4 shrink-0 place-items-center">
            <ProjectBadge projectId={projectId} />
          </span>
        )}
        <span className="truncate">
          {title}
          {!titleOnly && <span className="font-normal opacity-70"> · {projectName}</span>}
        </span>
      </button>
    </HintTooltip>
  );
});
