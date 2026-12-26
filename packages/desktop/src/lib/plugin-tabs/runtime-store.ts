import type { JsonValue } from "@cadencr/tab-sdk/protocol";
import { create } from "zustand";

import type { MergeAction, MergeMethod } from "@/api/generated";

import { BrokerError } from "./broker-errors";

/** What a guest asks for that only the user can grant. */
type ConfirmationSubject =
  | { kind: "open"; url: string }
  | {
      kind: "merge";
      /** The `web_url` of the repository. */
      repository: string;
      number: number;
      action: MergeAction;
      method: MergeMethod | null;
      deletesBranch: boolean;
    };

/** One such request, waiting on the user. */
export type PluginConfirmation = {
  id: number;
  instanceId: string;
  pluginName: string;
  resolve: (confirmed: boolean) => void;
} & ConfirmationSubject;

interface PluginTabRuntimeState {
  /** `ui.setBadge` text per instance (absent = no badge). */
  badges: Record<string, string>;
  /** What waits for the user's confirmation, oldest first. */
  confirmations: PluginConfirmation[];
  /** The instance whose Activity dialog is open, if any. */
  activityOpen: string | null;
}

/**
 * Renderer-side state of live custom tabs that React renders: tab badges,
 * confirmations and the open Activity dialog. Brokers and menus write
 * it; tab triggers and dialogs read it.
 */
export const usePluginTabRuntimeStore = create<PluginTabRuntimeState>(() => ({
  badges: {},
  confirmations: [],
  activityOpen: null,
}));

/** Show what the tab ran in its conversation (`null` closes the dialog). */
export function setPluginTabActivityOpen(instanceId: string | null): void {
  usePluginTabRuntimeStore.setState({ activityOpen: instanceId });
}

export function setPluginTabBadge(instanceId: string, text: string | null): void {
  usePluginTabRuntimeStore.setState((state) => {
    if ((state.badges[instanceId] ?? null) === text) return state;
    const badges = { ...state.badges };
    if (text === null) delete badges[instanceId];
    else badges[instanceId] = text;
    return { badges };
  });
}

let nextConfirmationId = 1;

/**
 * Asks the user; resolves with their answer. One at a time per guest: one
 * calling in a loop must not queue an endless chain of dialogs.
 */
export function requestConfirmation(
  { instanceId, plugin }: { instanceId: string; plugin: { name: string } },
  subject: ConfirmationSubject,
): Promise<boolean> {
  const { confirmations } = usePluginTabRuntimeStore.getState();
  if (confirmations.some((entry) => entry.instanceId === instanceId)) {
    throw new BrokerError("CAPABILITY_DENIED", "A confirmation is already open for this plugin");
  }
  return new Promise((resolve) => {
    const id = nextConfirmationId++;
    const entry = { ...subject, id, instanceId, pluginName: plugin.name, resolve };
    usePluginTabRuntimeStore.setState({ confirmations: [...confirmations, entry] });
  });
}

/** Answer (and drop) a pending confirmation. */
export function settleConfirmation(id: number, confirmed: boolean): void {
  const entry = usePluginTabRuntimeStore.getState().confirmations.find((item) => item.id === id);
  if (!entry) return;
  usePluginTabRuntimeStore.setState((state) => ({
    confirmations: state.confirmations.filter((item) => item.id !== id),
  }));
  entry.resolve(confirmed);
}

/** A closed tab declines whatever it was still asking. */
export function releasePluginTabInstance(instanceId: string): void {
  for (const entry of usePluginTabRuntimeStore.getState().confirmations) {
    if (entry.instanceId === instanceId) settleConfirmation(entry.id, false);
  }
}

/**
 * `state.*` (§7): per-instance values in renderer memory, kept as their JSON
 * text (what the 1 MiB cap measures). Module-level on purpose — it outlives
 * brokers, so it survives the guest being reloaded, recycled under the
 * live-guest cap, or its tab being moved or re-opened. Dropped when the tab
 * is closed (`clearInstanceState`).
 */
const instanceState = new Map<string, string>();

export function readInstanceState(instanceId: string): JsonValue {
  const text = instanceState.get(instanceId);
  return text === undefined ? null : (JSON.parse(text) as JsonValue);
}

export function writeInstanceState(instanceId: string, json: string): void {
  if (json === "null") instanceState.delete(instanceId);
  else instanceState.set(instanceId, json);
}

export function clearInstanceState(instanceId: string): void {
  instanceState.delete(instanceId);
}
