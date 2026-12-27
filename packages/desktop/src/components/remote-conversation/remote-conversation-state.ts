import type { Feature } from "@/api/generated";
import { certificateUrl, isMachineReachable, type MachineProblem } from "@/lib/mesh/machine-state";
import type { RegistryMachine } from "@/stores/machine-registry-store";
import type { RemoteConversationTarget } from "./useRemoteConversationTarget";

/** What the remote conversation view shows in place of a transcript, or the transcript. */
export type RemoteConversationState =
  | { kind: "finding_machine" }
  | { kind: "bundle_failed"; message: string | null }
  | { kind: "unknown_machine" }
  | { kind: "connecting"; machine: RegistryMachine }
  | { kind: "offline"; machine: RegistryMachine }
  | { kind: "cert_untrusted"; machine: RegistryMachine; url: string | null }
  | { kind: "revoked"; machine: RegistryMachine }
  | { kind: "error"; machine: RegistryMachine; problem: MachineProblem | null }
  | { kind: "not_found"; machine: RegistryMachine }
  | { kind: "ready"; machine: RegistryMachine; feature: Feature; projectPath: string };

/**
 * The view's state from the registry. A transcript already open stays shown
 * while its machine drops (`keepTranscript`): the view marks it offline
 * instead of taking the history away.
 */
export function remoteConversationState(
  target: RemoteConversationTarget,
  bundleProblem: string | null,
  keepTranscript: boolean,
): RemoteConversationState {
  const { machine, feature, projectPath } = target;
  if (!machine) {
    if (target.bundle === "failed") return { kind: "bundle_failed", message: bundleProblem };
    return target.bundle === "ready" ? { kind: "unknown_machine" } : { kind: "finding_machine" };
  }
  if (feature && projectPath && (keepTranscript || isMachineReachable(machine.connection))) {
    return { kind: "ready", machine, feature, projectPath };
  }
  switch (machine.connection) {
    case "offline":
      return { kind: "offline", machine };
    case "cert_untrusted":
      return { kind: "cert_untrusted", machine, url: certificateUrl(machine) };
    case "revoked":
      return { kind: "revoked", machine };
    case "error":
      return { kind: "error", machine, problem: machine.problem };
    // Only an answer from the machine itself says the conversation is gone: a
    // cached list read while it connects may predate it.
    case "online":
      return target.snapshotLoaded
        ? { kind: "not_found", machine }
        : { kind: "connecting", machine };
    case "connecting":
      return { kind: "connecting", machine };
  }
}
