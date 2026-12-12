import type { MeshNode, NodeCapabilities } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

/** Agent providers installed on a machine, by sign-in state. */
export interface ProviderSummary {
  connected: number;
  notConnected: number;
  unknown: number;
}

/**
 * Count the installed providers: signed in, signed out, and those whose CLI
 * cannot tell (`authenticated: null`). Providers that are not installed are
 * left out: they say nothing about what the machine can run.
 */
export function summarizeProviders(capabilities: NodeCapabilities): ProviderSummary {
  const summary: ProviderSummary = { connected: 0, notConnected: 0, unknown: 0 };
  for (const provider of capabilities.providers) {
    if (!provider.installed) continue;
    if (provider.authenticated === true) summary.connected += 1;
    else if (provider.authenticated === false) summary.notConnected += 1;
    else summary.unknown += 1;
  }
  return summary;
}

/** The machine runs another CadencR version than this one. */
export function hasVersionMismatch(node: MeshNode, self: MeshNode | undefined): boolean {
  return self !== undefined && node.cadencr_version !== self.cadencr_version;
}

/**
 * What the last failed call to a machine means, read from the service's
 * `last_error` text (`PeerError`'s display in `domain/mesh/client.rs`, and the
 * sync runner's introduction and `key refused` messages). Anything else is
 * `other`.
 */
export type LastErrorKind =
  | "unreachable"
  | "forgotten"
  | "unpaired"
  | "starting"
  | "unreadable"
  | "introduction"
  | "keyChanged"
  | "keyRefused"
  | "other";

export function classifyLastError(raw: string): LastErrorKind {
  if (raw.startsWith("unreachable")) return "unreachable";
  if (raw.startsWith("introduction")) return "introduction";
  if (raw.startsWith("key refused")) return "keyChanged";
  if (raw.startsWith("unreadable answer")) return "unreadable";
  if (raw.startsWith("refused")) {
    if (raw.includes("MESH_NODE_REVOKED")) return "unpaired";
    if (raw.includes("MESH_GATE_CLOSED")) return "starting";
    if (raw.includes("MESH_IDENTITY_KEY_CHANGED")) return "keyRefused";
    if (raw.startsWith("refused (401")) return "forgotten";
  }
  return "other";
}

/** `last_error` in plain words, with what to do about it. */
export function lastErrorMessage(raw: string, t: UiTranslator): string {
  switch (classifyLastError(raw)) {
    case "unreachable":
      return t(
        "settings.machines.peers.lastError.unreachable",
        "Can't be reached. Check that it is on, that its remote access is on, and that both machines share a network or a tunnel.",
      );
    case "forgotten":
      return t(
        "settings.machines.peers.lastError.forgotten",
        "It no longer recognizes this machine. Pair them again.",
      );
    case "unpaired":
      return t(
        "settings.machines.peers.lastError.unpaired",
        "It unpaired this machine. Pair them again to reconnect.",
      );
    case "starting":
      return t(
        "settings.machines.peers.lastError.starting",
        "It is starting up. It will answer in a moment.",
      );
    case "unreadable":
      return t(
        "settings.machines.peers.lastError.unreadable",
        "Its answer could not be read. Update CadencR on both machines to the same version.",
      );
    case "introduction":
      return t(
        "settings.machines.peers.lastError.introduction",
        "It could not introduce this machine to another one. CadencR tries again on the next sync.",
      );
    case "keyChanged":
      return t(
        "settings.machines.peers.lastError.keyChanged",
        "It presents another key than the one it was paired with, so this machine refuses it. If it lost its key, unpair it, then pair them again.",
      );
    case "keyRefused":
      return t(
        "settings.machines.peers.lastError.keyRefused",
        "It knows this machine by another key and refuses it. Unpair this machine on it, then pair them again.",
      );
    case "other":
      return t(
        "settings.machines.peers.lastError.other",
        "The last sync with it failed. CadencR tries again on its own.",
      );
  }
}
