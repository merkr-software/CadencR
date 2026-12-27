import { memo, type CSSProperties, type ReactElement } from "react";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import type { Feature } from "@/api/generated";
import { agentCardStateTextClass, attentionLabel } from "@/components/UnifiedAgentCardStatus";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import { PANE_GAP } from "@/lib/agents-view/pane-geometry";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { useFeatureStatus } from "@/stores/session-status-selectors";
import type { OutOfView } from "./useStripScroll";

interface AgentsEdgePillsProps {
  outOfView: OutOfView;
  /** Where the scrolling columns start: a lead pane hides nothing. */
  start: number;
  features: ReadonlyMap<number, Feature>;
  goTo: (id: number) => void;
}

/**
 * An agent that waits for the user, or failed, out of view: said at the edge it
 * is behind. A click goes to the nearest one.
 */
export const AgentsEdgePills = memo(function AgentsEdgePills({
  outOfView: { left, right },
  start,
  features,
  goTo,
}: AgentsEdgePillsProps): ReactElement {
  const nearestLeft = left.at(-1);
  const nearestRight = right[0];
  return (
    <>
      {nearestLeft !== undefined && (
        <EdgePill
          side="left"
          id={nearestLeft}
          title={features.get(nearestLeft)?.title ?? ""}
          count={left.length}
          style={{ left: start + PANE_GAP }}
          goTo={goTo}
        />
      )}
      {nearestRight !== undefined && (
        <EdgePill
          side="right"
          id={nearestRight}
          title={features.get(nearestRight)?.title ?? ""}
          count={right.length}
          style={{ right: 2 * PANE_GAP }}
          goTo={goTo}
        />
      )}
    </>
  );
});

function EdgePill({
  side,
  id,
  title,
  count,
  style,
  goTo,
}: {
  side: "left" | "right";
  id: number;
  title: string;
  count: number;
  style: CSSProperties;
  goTo: (id: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { state } = useFeatureAttention(id);
  const { kind } = useFeatureStatus(id);
  const status = attentionLabel(state, kind);
  return (
    <button
      type="button"
      data-agents-edge-pill={side}
      onClick={() => goTo(id)}
      style={style}
      aria-label={t("agents.view.edge.goTo", "{{status}}: {{title}}. Go there.", { status, title })}
      className="agents-edge-pill absolute top-12 z-[6] flex max-w-72 items-center gap-1.5 rounded-full border border-border bg-popover py-1.5 pr-3 pl-2.5 text-xs text-popover-foreground shadow-md outline-none hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {side === "left" && <ArrowLeftIcon className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className={cn("shrink-0 font-medium", agentCardStateTextClass(state))}>{status}</span>
      <span className="truncate font-medium">{title}</span>
      {count > 1 && (
        <span className="shrink-0 text-muted-foreground tabular-nums">+{count - 1}</span>
      )}
      {side === "right" && <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
    </button>
  );
}
