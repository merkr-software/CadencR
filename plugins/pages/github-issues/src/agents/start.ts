import type { ConversationSubject, ConversationTicket } from "@cadencr/tab-sdk";
import type {
  PluginComments,
  PluginIssueDetail,
  PluginPullDetail,
  PluginPullDiscussion,
} from "@cadencr/tab-sdk/api";

/** Cadencr refuses a longer attachment: what is left out is said, with where to read it. */
const MAX_BODY = 60_000;
const MAX_TITLE = 500;

export type PullPurpose = Exclude<ConversationSubject["purpose"], "work">;

/**
 * The first messages. Nothing people wrote on GitHub goes in them, only numbers
 * and commits: their text travels in the attached ticket, marked as external.
 */
export function pullDraft(
  purpose: PullPurpose,
  { number, head_sha, base_sha }: PluginPullDetail,
  /** `origin`, or the address of the repository the project was forked from. */
  remote: string,
): string {
  const fetch = `git fetch ${remote} pull/${number}/head ${base_sha}`;
  switch (purpose) {
    case "review":
      return [
        `Review pull request #${number}. The attached ticket says what it is for.`,
        "",
        `1. Run \`${fetch}\`, then read \`git diff ${base_sha}...${head_sha}\` and the code around it.`,
        "2. Look for bugs, regressions, security problems, missing tests and needless complexity. Check each one in the code before you keep it. Change no file and post nothing on GitHub.",
        `3. Hand over your findings with \`project_report_review_findings\` (pull request ${number}, head commit ${head_sha}). Write them in the language of the pull request: I read them beside the diff and decide which ones to publish.`,
      ].join("\n");
    case "address":
      return [
        `Address the open review threads of pull request #${number}. They are in the attached ticket, with the name of its branch.`,
        "",
        `1. Run \`${fetch}\` and work on that branch, from commit ${head_sha}.`,
        "2. For each thread, check that the remark is right, then make the change, or explain why not.",
        "3. Run the tests and tell me what you did, thread by thread. Push nothing and answer nothing on GitHub before I agree.",
      ].join("\n");
    case "checks":
      return [
        `The checks of pull request #${number} are failing. The attached ticket lists them, with the name of its branch.`,
        "",
        `1. Run \`${fetch}\` and work on that branch, from commit ${head_sha}.`,
        "2. Find out why each one fails, reproduce it here, and fix the cause.",
        "3. Tell me what was wrong and what you changed. Push nothing before I agree.",
      ].join("\n");
  }
}

/** Where Git fetches the pull request from: a fork's are in the repository it came from. */
export function remoteOf(pullUrl: string, repositoryUrl: string): string {
  const home = pullUrl.replace(/\/pull\/\d+\/?$/, "");
  return home.toLowerCase() === repositoryUrl.toLowerCase() ? "origin" : `${home}.git`;
}

export const issueDraft = (number: number): string =>
  `Work on issue #${number}. Read the attached ticket and the code it is about, then propose a plan before changing anything.`;

export function pullTicket(
  purpose: PullPurpose,
  pull: PluginPullDetail,
  discussion: PluginPullDiscussion | undefined,
): ConversationTicket {
  const failing = pull.check_runs.filter((check) => check.state === "failing");
  const open = discussion?.threads.filter((thread) => !thread.resolved) ?? [];
  return ticket(pull, [
    [
      `Pull request by ${pull.author?.login ?? "someone"}`,
      `Branch: ${pull.head_branch} into ${pull.base_branch}`,
      `Head commit: ${pull.head_sha}`,
      `Base commit: ${pull.base_sha}`,
    ].join("\n"),
    ...(purpose === "checks"
      ? [
          `## Failing checks\n\n${failing
            .map(({ name, url }) => `- ${name}${url ? `: ${url}` : ""}`)
            .join("\n")}`,
        ]
      : []),
    ...(purpose === "address" ? [`## Open threads\n\n${open.map(threadText).join("\n\n")}`] : []),
    `## Description\n\n${pull.body_markdown.trim() || "None."}`,
  ]);
}

export function issueTicket(
  issue: PluginIssueDetail,
  comments: PluginComments | undefined,
): ConversationTicket {
  const said = comments?.comments ?? [];
  return ticket(issue, [
    [
      `State: ${issue.state}`,
      ...(issue.labels.length
        ? [`Labels: ${issue.labels.map(({ name }) => name).join(", ")}`]
        : []),
      ...(issue.milestone ? [`Milestone: ${issue.milestone}`] : []),
      `Reported by: ${issue.author?.login ?? "someone"}`,
    ].join("\n"),
    issue.body_markdown.trim() || "No description.",
    ...(said.length
      ? [
          `## Comments\n\n${said
            .map(
              ({ author, body_markdown }) =>
                `**${author?.login ?? "Someone"}**: ${body_markdown.trim()}`,
            )
            .join("\n\n")}`,
        ]
      : []),
    // What is missing is said, so an agent does not take it for all there is.
    ...(!comments || comments.truncated
      ? [
          `[${comments ? "Older comments are" : "Its comments could not be read here: they are"} at ${issue.url}]`,
        ]
      : []),
  ]);
}

function threadText({
  path,
  line,
  side,
  comments,
}: PluginPullDiscussion["threads"][number]): string {
  const place = line == null ? path : `${path}:${line}${side === "old" ? " (before)" : ""}`;
  const said = comments.map(
    ({ author, body_markdown }) => `${author?.login ?? "Someone"}: ${body_markdown.trim()}`,
  );
  return `### ${place}\n\n${said.join("\n\n")}`;
}

function ticket(
  { number, title, url }: { number: number; title: string; url: string },
  parts: string[],
): ConversationTicket {
  const body = parts.join("\n\n");
  return {
    key: `#${number}`,
    title: title.trim().slice(0, MAX_TITLE) || `#${number}`,
    url,
    body:
      body.length > MAX_BODY
        ? `${body.slice(0, MAX_BODY)}\n\n[Cut here: the full text is at ${url}]`
        : body,
  };
}
