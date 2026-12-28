import type { Guide, GuideId } from "./guide-types";

/** Past three steps, most people close a guide before its end. */
export const MAX_GUIDE_STEPS = 3;

const worktrees: Guide = {
  id: "worktrees",
  introducedIn: "0.1.0",
  place: "new-conversation",
  copy: (t) => ({
    title: t("guides.worktrees.title", "One worktree per conversation"),
    description: t(
      "guides.worktrees.description",
      "Where an agent works, and how several of them change the same project at once.",
    ),
  }),
  steps: [
    {
      anchor: "worktree.mode",
      illustration: "worktree-isolation",
      shortcut: "agent-worktree-mode",
      copy: (t) => ({
        title: t("guides.worktrees.isolation.title", "Give each agent its own copy"),
        body: t(
          "guides.worktrees.isolation.body",
          "A worktree is a separate folder of your project, on its own branch. Agents work side by side without touching each other's files, or yours.",
        ),
      }),
    },
    {
      anchor: "worktree.branch",
      illustration: "worktree-branch",
      shortcut: "agent-launch-branch",
      copy: (t) => ({
        title: t("guides.worktrees.branch.title", "Choose where it starts"),
        body: t(
          "guides.worktrees.branch.body",
          "The new branch leaves from this one. You review the changes and merge them back when you are ready.",
        ),
      }),
    },
  ],
};

const agentsGrids: Guide = {
  id: "agents-grids",
  introducedIn: "0.18.0",
  place: "agents",
  copy: (t) => ({
    title: t("guides.agentsGrids.title", "Several agents side by side"),
    description: t(
      "guides.agentsGrids.description",
      "Follow and answer whole conversations at once, in grids you compose.",
    ),
  }),
  steps: [
    {
      anchor: "agents.grids",
      illustration: "agents-grids",
      shortcut: "agents-new-grid",
      copy: (t) => ({
        title: t("guides.agentsGrids.grids.title", "Your agents, in grids"),
        body: t(
          "guides.agentsGrids.grids.body",
          "The first grid fills itself with the agents that work or wait for you. Add your own grids for a project or a mission.",
        ),
      }),
    },
    {
      anchor: "agents.compose",
      illustration: "agents-compose",
      shortcut: "agents-compose",
      copy: (t) => ({
        title: t("guides.agentsGrids.compose.title", "Choose who is in a grid"),
        body: t(
          "guides.agentsGrids.compose.body",
          "Pick conversations one by one, or follow a whole project: its agents join the grid when they start working.",
        ),
      }),
    },
    {
      anchor: "agents.layout",
      illustration: "agents-layout",
      shortcut: "agents-layout",
      copy: (t) => ({
        title: t("guides.agentsGrids.layout.title", "Lay them out your way"),
        body: t(
          "guides.agentsGrids.layout.body",
          "Use a grid, full-height columns, or one large agent with the others beside it. Each grid keeps its own layout.",
        ),
      }),
    },
  ],
};

/** Every guide, newest concept first: the order of the lists. */
export const GUIDES: readonly Guide[] = [agentsGrids, worktrees];

export function guideById(id: GuideId): Guide {
  const guide = GUIDES.find((candidate) => candidate.id === id);
  if (!guide) throw new Error(`Guide "${id}" is missing from the catalog`);
  return guide;
}
