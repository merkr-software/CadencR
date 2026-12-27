import { createContext, use } from "react";
import type { PluginPullThread, PullFinding, PullFindingStatus } from "@cadencr/tab-sdk/api";

import type { PullRef } from "@/pulls/queries";
import type { DraftReviewStore } from "./useDraftReview";

/** What everything drawn on a line may do. */
export interface ReviewTools {
  pull: PullRef;
  /** The commit on screen, or the last that was. */
  headSha: string;
  store: DraftReviewStore;
  /** What is on its way, as `useAct` names it. */
  busy: string | null;
  reply: (thread: PluginPullThread, body: string) => Promise<boolean>;
  resolve: (thread: PluginPullThread, resolved: boolean) => Promise<boolean>;
  decide: (finding: PullFinding, status: PullFindingStatus) => Promise<boolean>;
}

export const ReviewContext = createContext<ReviewTools | null>(null);

export function useReviewTools(): ReviewTools {
  const tools = use(ReviewContext);
  if (!tools) throw new Error("ReviewContext is missing");
  return tools;
}
