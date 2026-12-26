import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import type { PluginTabSummary } from "@/api/generated";
import { isPage } from "@/hooks/usePluginPages";
import { backendUnavailableHere } from "@/components/plugin-tabs/plugin-tab-access";

/**
 * Pure helpers behind the Plugins settings section: what a tab's status,
 * permissions and switches mean in words. Kept free of React so the wording is
 * tested once and shared by the card, the consent dialog and the summaries.
 */

/** The settings section id — the `?section=` deep link other code points at. */
export const PLUGINS_SECTION_ID = "plugins";

/** What each scope of `docs/CUSTOM_TABS.md` §6 lets a tab do, in the user's terms. */
type ScopeCopy = { title: string; description: string };

const scopeDescriptions: Partial<Record<string, (t: UiTranslator) => ScopeCopy>> = {
  "features:read": (t) => ({
    title: t("customTabs.scope.conversation", "This conversation"),
    description: t(
      "customTabs.scope.conversationDescription",
      "See the conversation and its project, plus the project's other conversations.",
    ),
  }),
  "git:read": (t) => ({
    title: t("customTabs.scope.git", "Git"),
    description: t(
      "customTabs.scope.gitDescription",
      "Read the status, diffs, history and branches of this conversation's worktree.",
    ),
  }),
  "forge:read": (t) => ({
    title: t("customTabs.scope.pullRequests", "Pull requests"),
    description: t(
      "customTabs.scope.pullRequestsDescription",
      "Read the pull request status and checks of this conversation.",
    ),
  }),
  "files:read": (t) => ({
    title: t("customTabs.scope.files", "Files"),
    description: t(
      "customTabs.scope.filesDescription",
      "Read files in this conversation's worktree and see when they change.",
    ),
  }),
  "agent:observe": (t) => ({
    title: t("customTabs.scope.agentActivity", "Agent activity"),
    description: t(
      "customTabs.scope.agentActivityDescription",
      "Read this conversation's agent history and follow it live.",
    ),
  }),
  "workspace:read": (t) => ({
    title: t("customTabs.scope.workspace", "Whole workspace"),
    description: t(
      "customTabs.scope.workspaceDescription",
      "See every project and conversation in Cadencr, and what each agent is doing.",
    ),
  }),
  "projects:read": (t) => ({
    title: t("customPages.scope.projects", "Your projects"),
    description: t(
      "customPages.scope.projectsDescription",
      "See your projects' names and the repository each one tracks, not their conversations or files.",
    ),
  }),
  "issues:read": (t) => ({
    title: t("customPages.scope.issues", "Issues"),
    description: t(
      "customPages.scope.issuesAccess",
      "Read the issues of your projects' repositories, through the accounts connected to Cadencr. The plugin never sees the account's token.",
    ),
  }),
  "issues:write": (t) => ({
    title: t("customPages.scope.issuesWrite", "Comment on issues"),
    description: t(
      "customPages.scope.issuesWriteDescription",
      "Comment on, close and reopen issues in your name, through the accounts connected to Cadencr.",
    ),
  }),
  "pulls:read": (t) => ({
    title: t("customPages.scope.pullsRead", "Repository pull requests"),
    description: t(
      "customPages.scope.pullsReadDescription",
      "Read the pull requests of your projects' repositories: their code changes, discussion and checks. The plugin never sees the account's token.",
    ),
  }),
  "pulls:write": (t) => ({
    title: t("customPages.scope.pullsWrite", "Review pull requests"),
    description: t(
      "customPages.scope.pullsWriteDescription",
      "Comment on, review, close and reopen pull requests in your name, through the accounts connected to Cadencr.",
    ),
  }),
  "pulls:merge": (t) => ({
    title: t("customPages.scope.pullsMerge", "Merge pull requests"),
    description: t(
      "customPages.scope.pullsMergeDescription",
      "Merge pull requests in your name, within the rules each repository sets. Cadencr asks you to confirm each one.",
    ),
  }),
  "conversations:prepare": (t) => ({
    title: t("customPages.scope.startConversations", "Start conversations"),
    description: t(
      "customPages.scope.startConversationsDescription",
      "Open a new conversation with a draft and a ticket for you to review, then see its title, whether its agent is working and what a review found. It can't send anything or read your conversations.",
    ),
  }),
};

export function describeScope(scope: string, t: UiTranslator = translateUi): ScopeCopy {
  return (
    (Object.hasOwn(scopeDescriptions, scope) ? scopeDescriptions[scope]?.(t) : undefined) ?? {
      title: scope,
      description: t(
        "customTabs.scope.unknownDescription",
        "A permission this version of Cadencr does not know.",
      ),
    }
  );
}

export type CustomTabStatus = "blocked" | "valid" | "invalid" | "unavailable" | "not-built";

/**
 * A revoked (blocked) tab outranks everything: nothing on this computer makes
 * it run again. Then a broken manifest: fixing `tab.json` comes first. A
 * backend with no build for this platform outranks a missing page build,
 * which would not make the tab run here.
 */
export function customTabStatus(tab: PluginTabSummary): CustomTabStatus {
  if (tab.status === "blocked") return "blocked";
  if (tab.status === "invalid") return "invalid";
  if (backendUnavailableHere(tab)) return "unavailable";
  return tab.entry_present ? "valid" : "not-built";
}

/**
 * Whether a switch may turn the tab on. An invalid or blocked tab can be
 * switched off, never (back) on: the service would refuse it.
 */
export function canTurnOn(tab: Pick<PluginTabSummary, "status">): boolean {
  return tab.status === "valid";
}

/** A project override: `true`/`false` when set, `null` when it follows the global switch. */
export type ProjectOverride = boolean | null;
export type TriState = "inherit" | "on" | "off";

export function triStateOf(override: ProjectOverride | undefined): TriState {
  if (override === true) return "on";
  if (override === false) return "off";
  return "inherit";
}

export function overrideOf(state: TriState): ProjectOverride {
  if (state === "on") return true;
  if (state === "off") return false;
  return null;
}

/**
 * Where the tab is switched on, ignoring consent and validity: "On everywhere",
 * "On in N projects" or "Off". `overrides` maps project id → override for the
 * projects that have one.
 */
export function enablementSummary(
  tab: PluginTabSummary,
  overrides: ReadonlyMap<number, ProjectOverride>,
  projectIds: readonly number[],
  t: UiTranslator = translateUi,
): string {
  const global = tab.enablement.global === true;
  if (isPage(tab))
    return global ? t("customTabs.enablement.on", "On") : t("customTabs.enablement.off", "Off");
  const switchedOn = projectIds.filter((id) => overrides.get(id) ?? global).length;
  if (global && switchedOn === projectIds.length)
    return t("customTabs.enablement.everywhere", "On everywhere");
  if (switchedOn === 0)
    return global
      ? t("customTabs.enablement.newProjects", "On for new projects")
      : t("customTabs.enablement.off", "Off");
  return t("customTabs.enablement.projectCount", {
    count: switchedOn,
    defaultValue_zero: "On in {{count}} projects",
    defaultValue_one: "On in {{count}} project",
    defaultValue_other: "On in {{count}} projects",
  });
}

/** Switched on somewhere — the state in which a missing consent actually stops the tab. */
export function isSwitchedOnAnywhere(
  tab: PluginTabSummary,
  overrides: ReadonlyMap<number, ProjectOverride>,
): boolean {
  return tab.enablement.global === true || [...overrides.values()].some((value) => value === true);
}

/** What a tab's header says, on its own card and in its plugin's. */
export interface TabGlance {
  status: CustomTabStatus;
  /** On nowhere, whatever its switches still say. */
  off: boolean;
  /** Switched on, but stopped until the user reviews what it may do. */
  paused: boolean;
  /** Where it is on. */
  where: string;
}

export function tabGlance(
  tab: PluginTabSummary,
  {
    projects,
    overridesFor,
  }: {
    projects: readonly { id: number }[];
    overridesFor: (tabId: string) => ReadonlyMap<number, ProjectOverride>;
  },
  t: UiTranslator = translateUi,
): TabGlance {
  const overrides = overridesFor(tab.id);
  const projectIds = projects.map((project) => project.id);
  const status = customTabStatus(tab);
  // A blocked tab runs nowhere, whatever its switches still say.
  const off =
    status === "blocked" ||
    (tab.enablement.global !== true && !projectIds.some((id) => overrides.get(id) === true));
  return {
    status,
    off,
    // An invalid tab can't be consented to; its issues say why it is off.
    paused:
      tab.status === "valid" &&
      tab.enablement.consent_required &&
      isSwitchedOnAnywhere(tab, overrides),
    where: off
      ? t("customTabs.enablement.off", "Off")
      : enablementSummary(tab, overrides, projectIds, t),
  };
}
