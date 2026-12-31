import type { PrepareConversationParams, SurfaceIdentity } from "@cadencr/tab-sdk/protocol";
import type { z } from "zod";

import { badRequest } from "./broker-errors";
import type { GrantHolder } from "./broker-grant";
import type { PluginHttp } from "./broker-http";
import type { PluginStreamSocket } from "./broker-streams";
import type { NativeDelivery } from "./broker-native-delivery";

/** What the broker knows about the plugin behind an instance. */
export interface PluginIdentity {
  id: string;
  name: string;
  version: string;
  /** Whether tab.json names origins or lets the user choose one (`net.fetch`). */
  networked: boolean;
  /** Whether tab.json lists `commands` (`exec.run`); the service checks which. */
  hasCommands: boolean;
  /** Whether one of them may be left running (`exec.start`): pages only. */
  keepsCommandsRunning: boolean;
  /** Whether tab.json declares a `backend` (`backend.request`). */
  hasBackend: boolean;
  /** Native protocol of the declared backend; absent on older summaries. */
  backendProtocol?: number;
  /** The ids of tab.json's `shortcuts` that can fire (none taken by Cadencr). */
  shortcuts: readonly string[];
}

/** Opens a conversation prepared by the page of `plugin`, ready for the user to send. */
export type ConversationPreparer = (
  plugin: PluginIdentity,
  request: PrepareConversationParams,
) => Promise<void>;

/** What only a page can do (docs/CUSTOM_TABS.md §11.2). */
export interface PageRuntime {
  isVisible: () => boolean;
  prepareConversation: ConversationPreparer;
  openConversation: (featureId: number) => Promise<void>;
  openSettings: () => void;
}

/** Everything a method handler may use; one per broker. */
export interface BrokerRuntime {
  instanceId: string;
  /** `null` for a page. */
  featureId: number | null;
  plugin: PluginIdentity;
  grant: GrantHolder;
  http: PluginHttp;
  streams: PluginStreamSocket;
  nativeDelivery: NativeDelivery;
  /** Where the guest shows: only a tab has a conversation row to put an indicator on. */
  surface: SurfaceIdentity["kind"];
  /** `null` for a tab or an editor. */
  page: PageRuntime | null;
}

export interface MethodOutcome {
  result: unknown;
  /** Buffers moved (not copied) to the guest with the response. */
  transfer?: Transferable[];
}

export type MethodHandler = (params: unknown, runtime: BrokerRuntime) => Promise<MethodOutcome>;

export const NULL_OUTCOME: MethodOutcome = { result: null };

/** Validate guest params at the boundary; a mismatch is the guest's `BAD_REQUEST`. */
export function parseParams<T>(schema: z.ZodType<T>, params: unknown, method: string): T {
  const parsed = schema.safeParse(params ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? ` (${issue.path.join(".")})` : "";
  throw badRequest(`Invalid params for ${method}${where}: ${issue?.message ?? "unexpected shape"}`);
}
