import type {
  EditorAppearance,
  SurfaceIdentity,
  TabContext,
  ThemeSnapshot,
} from "@cadencr/tab-sdk/protocol";
import type { BackendFailureDeps } from "./broker-backend-failures";
import type { GrantDeps } from "./broker-grant";
import type { FetchLike } from "./broker-http";
import type { ConversationPreparer, PluginIdentity } from "./broker-runtime";
import type { SocketFactory } from "./broker-streams";

export interface PluginTabBrokerOptions {
  instanceId: string;
  /** The conversation it belongs to; `null` for a page. */
  featureId: number | null;
  plugin: PluginIdentity;
  /** `null` for a page. */
  context: TabContext | null;
  visible: boolean;
  surface?: SurfaceIdentity;
  appearance?: EditorAppearance;
}

/** Host-only seams; none is accessible from a guest's MessagePort. */
export interface PluginTabBrokerDeps {
  grant?: GrantDeps;
  backendFailures?: BackendFailureDeps;
  fetch?: FetchLike;
  socket?: SocketFactory;
  theme?: () => ThemeSnapshot;
  windowPorts?: boolean;
  connectionChanged?: (connected: boolean) => void;
  /** What a page asks the app to do for it. */
  page?: {
    prepareConversation: ConversationPreparer;
    openConversation: (featureId: number) => Promise<void>;
    openSettings: () => void;
  };
}
