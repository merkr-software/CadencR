interface DocPage {
  slug: string;
  title: string;
  navLabel: string;
  description: string;
  section:
    | "Start Here"
    | "Core Views"
    | "Features"
    | "Reference"
    | "Libraries"
    | "npm packages"
    | "Rust crates";
}

const DOC_PAGES: DocPage[] = [
  {
    slug: "",
    title: "Docs",
    navLabel: "Overview",
    description:
      "Practical guides to CadencR: agents, workspace, review, extensions, and machines.",
    section: "Start Here",
  },
  {
    slug: "installation",
    title: "Install CadencR on macOS and Linux",
    navLabel: "Installation",
    description:
      "Download, install, update, and uninstall CadencR on supported macOS and Linux systems.",
    section: "Start Here",
  },
  {
    slug: "concept",
    title: "The IDE for the era of agents",
    navLabel: "Concept",
    description: "How projects, conversations, agents, worktrees, and machines fit together.",
    section: "Start Here",
  },
  {
    slug: "workspace-pages",
    title: "Workspace pages",
    navLabel: "Workspace Pages",
    description:
      "Find your way around: command palette, pages, projects, first setup, and the phone layout.",
    section: "Start Here",
  },
  {
    slug: "feature-workspace",
    title: "Feature workspace",
    navLabel: "Feature Workspace",
    description:
      "Work with an agent, files, a browser, a terminal, and Git, in the layout you choose.",
    section: "Core Views",
  },
  {
    slug: "session-view",
    title: "Session view",
    navLabel: "Session View",
    description: "Read a conversation, follow its goal, and continue, stop, or resume the agent.",
    section: "Core Views",
  },
  {
    slug: "unified-agent-list",
    title: "Agents page",
    navLabel: "Agents Page",
    description: "Follow and answer several agents at once, each conversation whole, side by side.",
    section: "Core Views",
  },
  {
    slug: "sidebar",
    title: "Sidebar",
    navLabel: "Sidebar",
    description:
      "See what needs you, answer from the list, and choose what each conversation shows.",
    section: "Core Views",
  },
  {
    slug: "prompting",
    title: "Prompt",
    navLabel: "Prompt",
    description: "Give an agent context, send, steer or queue messages, and choose its model.",
    section: "Features",
  },
  {
    slug: "git",
    title: "Git in CadencR",
    navLabel: "Git",
    description:
      "Review changes, manage branches and stashes, and review pull requests on GitHub, GitLab, or Bitbucket.",
    section: "Features",
  },
  {
    slug: "editor",
    title: "Editor",
    navLabel: "Editor",
    description:
      "Navigate files, edit with language tooling, draw diagrams, or use your own Neovim.",
    section: "Features",
  },
  {
    slug: "terminal",
    title: "Terminal",
    navLabel: "Terminal",
    description: "Run commands in persistent shell panes tied to your conversation.",
    section: "Features",
  },
  {
    slug: "browser",
    title: "Browser",
    navLabel: "Browser",
    description:
      "Preview local apps, keep browser tabs scoped to a feature, and send page context back to an agent.",
    section: "Features",
  },
  {
    slug: "mcp",
    title: "MCP & orchestration",
    navLabel: "MCP & Orchestration",
    description:
      "Use CadencR's workspace and project MCP tools to search session history, coordinate agents, and run provider-neutral orchestration commands.",
    section: "Features",
  },
  {
    slug: "custom-actions",
    title: "Custom actions",
    navLabel: "Custom Actions",
    description:
      "Reusable shell commands you run on demand, from a shortcut, or on a schedule, with their output and past runs kept in the conversation.",
    section: "Features",
  },
  {
    slug: "schedules",
    title: "Schedules",
    navLabel: "Schedules",
    description: "Send agent prompts once or on a recurring rule, in the conversation you choose.",
    section: "Features",
  },
  {
    slug: "machines",
    title: "Work across machines",
    navLabel: "Machines",
    description:
      "Pair your computers and servers, then start, follow and hand off agent work on any of them.",
    section: "Features",
  },
  {
    slug: "rewind-and-fork",
    title: "Rewind & Fork",
    navLabel: "Rewind & Fork",
    description:
      "Return to an earlier turn or branch a conversation while understanding what happens to code.",
    section: "Features",
  },
  {
    slug: "usage-stats",
    title: "Usage and plan limits",
    navLabel: "Usage & Plan Limits",
    description:
      "See what is left of your plans, and your tokens and messages by day, provider, and model.",
    section: "Features",
  },
  {
    slug: "marketplace",
    title: "Marketplace",
    navLabel: "Marketplace",
    description:
      "Discover, install, update, and manage themes, agent providers, custom tabs, sidebar pages, language servers, skills, and MCP servers.",
    section: "Features",
  },
  {
    slug: "themes",
    title: "Themes & appearance",
    navLabel: "Themes",
    description: "Install a marketplace theme or create, edit, export, and publish your own.",
    section: "Features",
  },
  {
    slug: "shortcuts",
    title: "Shortcuts",
    navLabel: "Shortcuts",
    description: "Every keyboard shortcut of CadencR, by place in the app.",
    section: "Features",
  },
  {
    slug: "approvals",
    title: "Approvals & permissions",
    navLabel: "Approvals & Permissions",
    description:
      "Choose how much an agent may do alone, and answer its plans, permissions, and questions.",
    section: "Reference",
  },
  {
    slug: "worktrees",
    title: "Worktrees",
    navLabel: "Worktrees",
    description: "Choose a branch and checkout for a task, reuse work safely, and control cleanup.",
    section: "Reference",
  },
  {
    slug: "providers",
    title: "Providers & profiles",
    navLabel: "Providers",
    description:
      "Configure local agent CLIs, select native profiles, or author a local ACP connector.",
    section: "Reference",
  },
  {
    slug: "remote-access",
    title: "Remote access",
    navLabel: "Remote Access",
    description: "Pair a phone, tablet, or browser with the host running your workspace.",
    section: "Reference",
  },
  {
    slug: "cli",
    title: "Command line",
    navLabel: "Command Line",
    description:
      "Open projects and files, add projects, update CadencR, and run it headless with the cadencr command.",
    section: "Reference",
  },
  {
    slug: "settings",
    title: "Settings",
    navLabel: "Settings",
    description:
      "What each settings page holds, from language and notifications to privacy and storage.",
    section: "Reference",
  },
  {
    slug: "libraries",
    title: "CadencR libraries for custom tabs and providers",
    navLabel: "Libraries overview",
    description:
      "Choose an npm package or Rust crate to build a CadencR custom tab, sidebar page, or agent provider.",
    section: "Libraries",
  },
  {
    slug: "marketplace-publishing",
    title: "Publish to the marketplace",
    navLabel: "Publish to the marketplace",
    description:
      "Prepare an extension, publish immutable GitHub Release assets, and submit a marketplace registry pull request.",
    section: "Libraries",
  },
  {
    slug: "tab-sdk",
    title: "@cadencr/tab-sdk: custom tab SDK",
    navLabel: "@cadencr/tab-sdk",
    description:
      "Connect a custom tab or page to CadencR, call typed APIs, subscribe to events, and test with a fake host.",
    section: "npm packages",
  },
  {
    slug: "tab-kit",
    title: "@cadencr/tab-kit: custom tab UI",
    navLabel: "@cadencr/tab-kit",
    description:
      "Build theme-aware custom tabs and pages with React components, bundled fonts, and a Tailwind CSS v4 preset.",
    section: "npm packages",
  },
  {
    slug: "tab-backend",
    title: "cadencr-tab-backend: native custom tab backends",
    navLabel: "cadencr-tab-backend",
    description:
      "Write a Rust backend for a custom tab with stdio framing, scoped API access, and conformance checks.",
    section: "Rust crates",
  },
  {
    slug: "provider-sdk",
    title: "cadencr-provider-sdk: agent provider harness",
    navLabel: "cadencr-provider-sdk",
    description:
      "Implement the command contract for a native CadencR agent provider speaking ACP v1.",
    section: "Rust crates",
  },
];

interface DocSection {
  title: DocPage["section"];
  pages: DocPage[];
}

const SECTION_ORDER: DocPage["section"][] = [
  "Start Here",
  "Core Views",
  "Features",
  "Reference",
  "Libraries",
  "npm packages",
  "Rust crates",
];

export const DOC_SECTIONS: DocSection[] = SECTION_ORDER.map((section) => ({
  title: section,
  pages: DOC_PAGES.filter((page) => page.section === section),
}));

export function getDocHref(slug: string): string {
  const base = import.meta.env.BASE_URL;
  return slug.length > 0 ? `${base}docs/${slug}/` : `${base}docs/`;
}
