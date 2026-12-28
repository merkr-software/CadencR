import type { Guide } from "../guide-types";

/** Reviewing the work: the tools beside a conversation. */

export const reviewChanges: Guide = {
  id: "review-changes",
  introducedIn: "0.1.0",
  group: "review",
  place: "git",
  copy: (t) => ({
    title: t("guides.reviewChanges.title", "Review what an agent changed"),
    description: t(
      "guides.reviewChanges.description",
      "Read its changes, comment on a line, then commit or open a pull request.",
    ),
  }),
  steps: [
    {
      anchor: "git.views",
      illustration: "git-changes",
      shortcut: "pane-git",
      copy: (t) => ({
        title: t("guides.reviewChanges.views.title", "See every change"),
        body: t(
          "guides.reviewChanges.views.body",
          "Read what is not committed yet, or everything the branch adds, before anyone else does.",
        ),
      }),
    },
    {
      anchor: "git.file",
      illustration: "git-comment",
      copy: (t) => ({
        title: t("guides.reviewChanges.comment.title", "Comment right on a line"),
        body: t(
          "guides.reviewChanges.comment.body",
          "Point at a line and press + to say what is wrong. Send your comments together, and the agent corrects its work.",
        ),
      }),
    },
    {
      anchor: "git.actions",
      illustration: "git-ship",
      shortcut: "git-actions",
      copy: (t) => ({
        title: t("guides.reviewChanges.actions.title", "Commit, push, open a pull request"),
        body: t(
          "guides.reviewChanges.actions.body",
          "This button always offers the next step. The arrow beside it opens all the others.",
        ),
      }),
    },
  ],
};

export const tabs: Guide = {
  id: "tabs",
  introducedIn: "0.1.0",
  group: "review",
  place: "conversation",
  copy: (t) => ({
    title: t("guides.tabs.title", "Everything beside the conversation"),
    description: t(
      "guides.tabs.description",
      "Its terminal, changes, browser and files, in tabs you can split.",
    ),
  }),
  steps: [
    {
      anchor: "layout.tabs",
      illustration: "tabs-tools",
      copy: (t) => ({
        title: t("guides.tabs.tools.title", "Each conversation has its own tools"),
        body: t(
          "guides.tabs.tools.body",
          "They all work where the agent works. Drag a tab to an edge of the screen to keep two of them side by side.",
        ),
      }),
    },
    {
      anchor: "layout.auto",
      illustration: "tabs-auto-layout",
      shortcut: "layout-auto-toggle",
      copy: (t) => ({
        title: t("guides.tabs.auto.title", "Let the screen follow the agent"),
        body: t(
          "guides.tabs.auto.body",
          "With auto layout, a page that opens takes its place beside the conversation instead of covering it.",
        ),
      }),
    },
  ],
};

export const browser: Guide = {
  id: "browser",
  introducedIn: "0.5.0",
  group: "review",
  place: "browser",
  copy: (t) => ({
    title: t("guides.browser.title", "Show the agent what you see"),
    description: t(
      "guides.browser.description",
      "Open your app beside the conversation, and point at what to change.",
    ),
  }),
  steps: [
    {
      anchor: "browser.address",
      illustration: "browser-app",
      shortcut: "pane-browser",
      copy: (t) => ({
        title: t("guides.browser.app.title", "Open your app here"),
        body: t(
          "guides.browser.app.body",
          "Type its local address, or any site. You watch the agent's changes on the page, right beside the conversation.",
        ),
      }),
    },
    {
      anchor: "browser.comment",
      illustration: "browser-comment",
      shortcut: "browser-add-comment",
      copy: (t) => ({
        title: t("guides.browser.comment.title", "Point at what to change"),
        body: t(
          "guides.browser.comment.body",
          "Click an element of the page and write what is wrong. The agent receives your words with the exact element.",
        ),
      }),
    },
  ],
};
