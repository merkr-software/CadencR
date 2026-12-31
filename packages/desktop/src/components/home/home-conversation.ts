import type { AgentCatalog } from "@/api/agentRuntime";
import type { AttentionState } from "@/lib/sidebar-attention";

/** The conversation a Home tab sums up, as each of its sections needs it. */
export interface HomeConversation {
  featureId: number;
  /** Owns the tabs around: the conversation's own, or one pane's of the Agents page. */
  layoutFeatureId: number;
  projectId: number;
  /** Its session's store key (`ws-feature-<id>`). */
  sessionKey: string;
  /** Whether its folder is a Git repository; undefined until known. */
  hasGit: boolean | undefined;
  /** The agents it can run, to name its model as its composer does; undefined until read. */
  providers: AgentCatalog["providers"] | undefined;
  state: AttentionState;
  /** On screen: what is asked again and again stops with it. */
  active: boolean;
}
