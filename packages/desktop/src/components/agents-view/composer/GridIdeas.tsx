import { memo, useMemo, type ReactElement } from "react";
import { proposeGrids, type GridIdea } from "@/lib/agents-view/grid-ideas";
import type { GridSeed } from "@/lib/agents-view/agents-grid";
import { computeStrip } from "@/lib/agents-view/pane-geometry";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { StateOf } from "@/lib/agents-view/screen-members";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { CELL_COLOR } from "../AgentsMap";
import { noMissionLabel } from "../finder-facets";
import type { AgentsData } from "../useAgentsData";

/** Grids to start from, each drawn with the agents it would hold now. */
export const GridIdeas = memo(function GridIdeas({
  data,
  onPick,
}: {
  data: AgentsData;
  onPick: (seed: GridSeed) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const grids = useAgentsViewStore((state) => state.grids);
  const gridId = useAgentsViewStore((state) => state.gridId);
  const previousGridId = useAgentsViewStore((state) => state.previousGridId);
  const ideas = useMemo(
    () =>
      proposeGrids({
        ...data,
        grids,
        gridId,
        previousGridId,
        names: {
          calling: t("agents.view.ideas.calling", "Waiting for you"),
          unread: t("agents.view.ideas.unread", "To read"),
          alone: noMissionLabel(),
        },
      }),
    [data, gridId, grids, previousGridId, t],
  );
  if (ideas.length === 0) return null;
  return (
    <section className="px-5 py-5">
      <h3 className="text-[13px] font-medium text-muted-foreground">
        {t("agents.view.ideas.title", "Start from")}
      </h3>
      <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] gap-x-5 gap-y-5">
        {ideas.map((idea) => (
          <button
            key={`${idea.kind}:${idea.name}`}
            type="button"
            onClick={() => onPick(idea.seed)}
            className="group/idea flex flex-col gap-0.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background"
          >
            <MiniGrid idea={idea} stateOf={data.stateOf} />
            <span className="mt-1.5 line-clamp-2 text-[13px] leading-snug font-semibold">
              {idea.kind === "copy"
                ? t("agents.view.ideas.copy", "Like “{{name}}”", { name: idea.name })
                : idea.name}
            </span>
            <span className="text-xs leading-normal text-muted-foreground">
              {describe(idea, t)}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
});

function describe({ kind, seed }: GridIdea, t: UiTranslator): string {
  switch (kind) {
    case "mission":
      return seed.layout === "lead"
        ? t("agents.view.ideas.missionLead", "The mission, its coordinator large")
        : t("agents.view.ideas.mission", "The mission and its coordinator");
    case "calling":
      return t("agents.view.ideas.callingHint", "A question or a failure");
    case "unread":
      return t("agents.view.ideas.unreadHint", "Finished, not read yet");
    case "project":
      return t("agents.view.ideas.projectHint", "Everything that moves in the project");
    case "alone":
      return t("agents.view.ideas.aloneHint", "Those you started one by one");
    case "copy":
      return t("agents.view.ideas.copyHint", "A copy, to change");
  }
}

/** The usual screen the miniatures stand for. */
const SAMPLE = { width: 1200, height: 760, columns: 3 };

function MiniGrid({ idea, stateOf }: { idea: GridIdea; stateOf: StateOf }): ReactElement {
  const { screen: ids, columns, ...look } = idea.preview;
  const strip = computeStrip({ ...SAMPLE, ...look, ids, columns: columns ?? SAMPLE.columns });
  const percent = (value: number, whole: number): string => `${(100 * value) / whole}%`;
  return (
    <span
      aria-hidden="true"
      className="relative block aspect-[1200/760] w-full overflow-hidden rounded-lg border border-border bg-foreground/3 group-hover/idea:border-primary/60"
    >
      {strip.panes.map(({ id, left, top, width, height }) => (
        <span
          key={id}
          style={{
            left: percent(left, strip.contentWidth),
            top: percent(top, strip.height),
            width: percent(width, strip.contentWidth),
            height: percent(height, strip.height),
          }}
          className="absolute p-px"
        >
          <span className={`block size-full rounded-[3px] opacity-80 ${CELL_COLOR[stateOf(id)]}`} />
        </span>
      ))}
    </span>
  );
}
