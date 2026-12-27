import { CadencrError } from "../errors.js";
import {
  negotiateApiVersion,
  type ApiRequestParams,
  type EditorAppearance,
  type ExecProcess,
  type SurfaceIdentity,
  type ApiVersionRange,
  type JsonValue,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type PrepareConversationParams,
  type TabContext,
  type TabIndicator,
  type ThemeSnapshot,
  type WireHttpResponse,
} from "../protocol.js";
import { jsonResponse } from "./fixtures.js";

/** The fake host's mutable state, shared with its default handlers. */
export interface HostState {
  context: TabContext | null;
  theme: ThemeSnapshot;
  capabilities: string[];
  visible: boolean;
  surface?: SurfaceIdentity;
  focused?: boolean;
  editorAppearance?: EditorAppearance;
  shortcuts: string[];
  instanceId: string;
  plugin: { id: string; version: string };
  apiVersions: ApiVersionRange;
  config: Record<string, unknown>;
  storage: Map<string, JsonValue>;
  instanceState: { value: JsonValue };
  badge: string | null;
  indicators: readonly TabIndicator[];
  prepared: PrepareConversationParams[];
  opened: number[];
  /** What `exec.list` answers. */
  processes: ExecProcess[];
  routes: Map<string, (request: ApiRequestParams) => WireHttpResponse | Promise<WireHttpResponse>>;
  subscriptions: Map<string, { topic: string; params?: Record<string, unknown> }>;
  seqs: Map<string, number>;
  subscriptionCounter: number;
}

type Handlers = {
  [M in MethodName]: (params: MethodParams<M>) => MethodResult<M> | Promise<MethodResult<M>>;
};

type ProcessHandlers = Pick<Handlers, "exec.start" | "exec.list" | "exec.stop">;

function requirePage(state: HostState, refusal: string): void {
  if (state.surface?.kind !== "page") throw new CadencrError("CAPABILITY_DENIED", refusal);
}

/** `exec.start` is denied until a test handles it; `exec.list` answers `state.processes`. */
export function createProcessHandlers(
  state: HostState,
  setProcesses: (processes: ExecProcess[]) => void,
): ProcessHandlers {
  return {
    "exec.start": ({ program }) => {
      throw new CadencrError("PLUGIN_EXEC_DENIED", `No test handler for exec.start ${program}`);
    },
    "exec.list": () => {
      requirePage(state, "Only a page keeps commands running");
      return state.processes;
    },
    "exec.stop": ({ id }) => {
      requirePage(state, "Only a page keeps commands running");
      const process = state.processes.find((one) => one.id === id);
      if (!process) throw new CadencrError("PLUGIN_PROCESS_NOT_FOUND", "No such process");
      if (process.state === "exited") return null;
      const endedAt = new Date().toISOString();
      setProcesses(
        state.processes.map((one) =>
          one === process
            ? { ...one, state: "exited", endedAt, endReason: "stopped_by_page" }
            : one,
        ),
      );
      return null;
    },
  };
}

type UiHandlers = Pick<Handlers, Extract<keyof Handlers, `ui.${string}`>>;

function createUiHandlers(state: HostState): UiHandlers {
  return {
    "ui.toast": () => null,
    "ui.openExternal": () => null,
    "ui.openSettings": () => {
      requirePage(state, "Only a page can open its settings");
      return null;
    },
    "ui.setBadge": ({ text }) => {
      state.badge = text;
      return null;
    },
    "ui.setIndicators": ({ indicators }) => {
      if (state.surface && state.surface.kind !== "tab") {
        throw new CadencrError("CAPABILITY_DENIED", "Only a tab can show indicators");
      }
      state.indicators = indicators;
      return null;
    },
  };
}

/** Sensible answers for every method: in-memory storage/state, routed
 *  `api.request`, recorded subscriptions, denied `net.fetch`, `exec.run` and
 *  `backend.request` (a test installs a handler with `host.handle`). */
export function createDefaultHandlers(state: HostState): Omit<Handlers, keyof ProcessHandlers> {
  return {
    hello: ({ apiVersions }) => {
      const apiVersion = negotiateApiVersion(apiVersions, state.apiVersions);
      if (apiVersion === null) {
        throw new CadencrError(
          "PLUGIN_API_UNSUPPORTED",
          `Host speaks API v${state.apiVersions[0]}–v${state.apiVersions[1]}`,
        );
      }
      return {
        apiVersion,
        instanceId: state.instanceId,
        plugin: state.plugin,
        context: state.context,
        theme: state.theme,
        capabilities: state.capabilities,
        visible: state.visible,
        surface: state.surface,
        focused: state.focused,
        editorAppearance: state.editorAppearance,
        shortcuts: state.shortcuts,
      };
    },
    "api.request": (request) => {
      const route = state.routes.get(`${request.method} ${request.path}`);
      if (route) return route(request);
      return jsonResponse(404, {
        error: `No test route for ${request.method} ${request.path}`,
        code: "NOT_FOUND",
      });
    },
    "streams.subscribe": ({ topic, params }) => {
      const subscriptionId = `sub-${++state.subscriptionCounter}`;
      state.subscriptions.set(subscriptionId, { topic, params });
      return { subscriptionId };
    },
    "streams.unsubscribe": ({ subscriptionId }) => {
      state.subscriptions.delete(subscriptionId);
      state.seqs.delete(subscriptionId);
      return null;
    },
    "backend.subscribe": ({ topic }) => {
      const subscriptionId = `backend-${++state.subscriptionCounter}`;
      state.subscriptions.set(subscriptionId, { topic });
      return { subscriptionId };
    },
    "backend.unsubscribe": ({ subscriptionId }) => {
      state.subscriptions.delete(subscriptionId);
      return null;
    },
    "backend.ack": () => null,
    "storage.get": ({ key }) => state.storage.get(key) ?? null,
    "storage.set": ({ key, value }) => {
      state.storage.set(key, value);
      return null;
    },
    "storage.delete": ({ key }) => {
      state.storage.delete(key);
      return null;
    },
    "storage.list": () => [...state.storage.keys()],
    "state.get": () => state.instanceState.value,
    "state.set": ({ value }) => {
      state.instanceState.value = value;
      return null;
    },
    "config.get": () => state.config,
    "net.fetch": ({ url }) => {
      throw new CadencrError("PLUGIN_NETWORK_DENIED", `No test handler for net.fetch ${url}`);
    },
    "exec.run": ({ program }) => {
      throw new CadencrError("PLUGIN_EXEC_DENIED", `No test handler for exec.run ${program}`);
    },
    "backend.request": ({ method }) => {
      throw new CadencrError(
        "PLUGIN_BACKEND_UNDECLARED",
        `No test handler for backend.request ${method}`,
      );
    },
    "conversations.prepare": (params) => {
      requirePage(state, "Only a page can prepare a conversation");
      state.prepared.push(params);
      return null;
    },
    "conversations.open": ({ featureId }) => {
      requirePage(state, "Only a page can open a conversation");
      state.opened.push(featureId);
      return null;
    },
    ...createUiHandlers(state),
  };
}
