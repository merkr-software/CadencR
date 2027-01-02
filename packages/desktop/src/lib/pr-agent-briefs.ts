/**
 * What the agent is told when the user hands it a step of a pull request. The
 * service words the failing checks (`getPrCiBrief`), which it also sends itself. In
 * English like every briefing (`formatPrThreadsForAgent`): the agent reads it,
 * and answers in the conversation's language.
 */
import { prSubject } from "@/lib/pr-review-threads";
import type { ThreadPr } from "@/lib/thread-prs";

/** Another branch's pull request: the agent has to know its folder holds something else. */
function branchNote({ branch, isCurrent }: ThreadPr): string[] {
  return isCurrent ? [] : ["", `It is on the branch \`${branch}\`, not the one checked out here.`];
}

export function formatTargetUpdateForAgent(entry: ThreadPr, conflicts: boolean): string {
  const { source_branch: source, target_branch: target } = entry.pr;
  const request = conflicts
    ? `${prSubject(entry.pr)} has merge conflicts. Please bring \`${target}\` into \`${source}\` and resolve them, keeping what both sides meant.`
    : `${prSubject(entry.pr)} is out of date with its target. Please bring \`${target}\` into \`${source}\`.`;
  return [request, ...branchNote(entry)].join("\n");
}
