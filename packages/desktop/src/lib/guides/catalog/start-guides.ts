import type { Guide } from "../guide-types";

/** Starting an agent: what the composer decides before the first message. */

/** The skill that puts one question to several models. */
export const COUNCIL_COMMAND = "cadencr:council";

export const modeModel: Guide = {
  id: "mode-model",
  introducedIn: "0.1.0",
  group: "start",
  place: "new-conversation",
  copy: (t) => ({
    title: t("guides.modeModel.title", "Autonomy and model"),
    description: t(
      "guides.modeModel.description",
      "How much an agent may do on its own, and which model does the work.",
    ),
  }),
  steps: [
    {
      anchor: "composer.mode",
      illustration: "mode-autonomy",
      shortcut: "agent-permission-mode",
      copy: (t) => ({
        title: t("guides.modeModel.mode.title", "Decide how much it does alone"),
        body: t(
          "guides.modeModel.mode.body",
          "From asking you before each change to working without stopping. You can switch at any moment.",
        ),
      }),
    },
    {
      anchor: "composer.model",
      illustration: "model-choice",
      shortcut: "agent-model-picker",
      copy: (t) => ({
        title: t("guides.modeModel.model.title", "Pick the model for the task"),
        body: t(
          "guides.modeModel.model.body",
          "A light model answers fast and costs less, a large one goes further on hard work. Some also let you choose how long they think.",
        ),
      }),
    },
  ],
};

export const worktrees: Guide = {
  id: "worktrees",
  introducedIn: "0.1.0",
  group: "start",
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

export const promptSyntax: Guide = {
  id: "prompt-syntax",
  introducedIn: "0.7.0",
  group: "start",
  place: "conversation",
  copy: (t) => ({
    title: t("guides.promptSyntax.title", "More than text in a message"),
    description: t(
      "guides.promptSyntax.description",
      "Point at files and other conversations, or call a skill.",
    ),
  }),
  steps: [
    {
      anchor: "composer.prompt",
      illustration: "prompt-mentions",
      copy: (t) => ({
        title: t("guides.promptSyntax.mentions.title", "Point at a file or a conversation"),
        body: t(
          "guides.promptSyntax.mentions.body",
          "Type @ to pick a file, or @@ to pick another conversation. The agent knows exactly what you are talking about.",
        ),
      }),
    },
    {
      anchor: "composer.prompt",
      illustration: "prompt-skills",
      copy: (t) => ({
        title: t("guides.promptSyntax.skills.title", "Call a command or a skill"),
        body: t(
          "guides.promptSyntax.skills.body",
          "Type / to see them all. Those that start with /cadencr: bring in other agents: to review the work, split it up or take it over.",
        ),
      }),
    },
  ],
};

export const council: Guide = {
  id: "council",
  introducedIn: "0.18.0",
  group: "start",
  place: "new-conversation",
  draft: `/${COUNCIL_COMMAND} `,
  copy: (t) => ({
    title: t("guides.council.title", "Several models on one task"),
    description: t(
      "guides.council.description",
      "Let them debate a question, or compete on the same work.",
    ),
  }),
  steps: [
    {
      anchor: "composer.prompt",
      illustration: "council-debate",
      copy: (t) => ({
        title: t("guides.council.debate.title", "Hold a council"),
        body: t(
          "guides.council.debate.body",
          "Start your message with /cadencr:council. The models you pick answer, read each other and argue, then you get one conclusion.",
        ),
      }),
    },
    {
      anchor: "composer.prompt",
      illustration: "council-race",
      copy: (t) => ({
        title: t("guides.council.race.title", "Or run a race"),
        body: t(
          "guides.council.race.body",
          "With /cadencr:race, each model does the same task in its own worktree. You compare the results and keep the best one.",
        ),
      }),
    },
  ],
};
