import type { Guide } from "../guide-types";

/** Following agents: what they do, what they wait for, what they cost. */

export const steer: Guide = {
  id: "steer",
  introducedIn: "0.15.0",
  group: "follow",
  place: "conversation",
  copy: (t) => ({
    title: t("guides.steer.title", "Write to an agent at work"),
    description: t(
      "guides.steer.description",
      "Correct its course right away, or line up what comes next.",
    ),
  }),
  steps: [
    {
      anchor: "composer.send",
      illustration: "steer-queue",
      shortcut: "agent-send",
      copy: (t) => ({
        title: t("guides.steer.send.title", "Steer it, or queue what comes next"),
        body: t(
          "guides.steer.send.body",
          "Send a message while an agent works: it reads it on the way and adjusts. To keep one for when it has finished, queue it.",
        ),
      }),
    },
  ],
};

export const forMe: Guide = {
  id: "for-me",
  introducedIn: "0.13.0",
  group: "follow",
  place: "sidebar",
  copy: (t) => ({
    title: t("guides.forMe.title", "Who is waiting for you"),
    description: t(
      "guides.forMe.description",
      "Questions, finished work and failures, in one list for all your projects.",
    ),
  }),
  steps: [
    {
      anchor: "sidebar.for-me",
      illustration: "for-me",
      shortcut: "attention-next-needs-you",
      copy: (t) => ({
        title: t("guides.forMe.list.title", "Your turn, in one list"),
        body: t(
          "guides.forMe.list.body",
          "When an agent asks something, finishes or fails, its conversation comes to the top of the sidebar, most urgent first.",
        ),
      }),
    },
  ],
};

export const agentsGrids: Guide = {
  id: "agents-grids",
  introducedIn: "0.18.0",
  group: "follow",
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

export const rowDetails: Guide = {
  id: "row-details",
  introducedIn: "0.18.0",
  group: "follow",
  place: "sidebar",
  copy: (t) => ({
    title: t("guides.rowDetails.title", "A conversation at a glance"),
    description: t(
      "guides.rowDetails.description",
      "Its tasks, its changes and what it uses, without opening it.",
    ),
  }),
  steps: [
    {
      anchor: "sidebar.conversation",
      illustration: "row-details",
      copy: (t) => ({
        title: t("guides.rowDetails.hover.title", "Hover a conversation to see inside"),
        body: t(
          "guides.rowDetails.hover.body",
          "You see how far its tasks are, the last messages, the changes, and the processor and memory it uses, without leaving yours.",
        ),
      }),
    },
  ],
};

export const usageLimits: Guide = {
  id: "usage-limits",
  introducedIn: "0.18.0",
  group: "follow",
  place: "sidebar",
  copy: (t) => ({
    title: t("guides.usageLimits.title", "What is left of your plan"),
    description: t(
      "guides.usageLimits.description",
      "Keep an eye on your usage limits, and resume after a reset.",
    ),
  }),
  steps: [
    {
      anchor: "sidebar.limits",
      illustration: "usage-limits",
      copy: (t) => ({
        title: t("guides.usageLimits.strip.title", "Your limits, always in sight"),
        body: t(
          "guides.usageLimits.strip.body",
          "Hover a mark for the details and to choose which limit it shows. When a limit stops a conversation, you can have it resume after the reset.",
        ),
      }),
    },
  ],
};
