import type { NodeCapabilities } from "@/api/generated";
import { useUiTranslation } from "@/lib/i18n/ui";
import { CapabilityState } from "./CapabilityState";
import { summarizeProviders } from "./mesh-node-summary";

/**
 * A paired machine's capabilities in one line: whether it runs agents, then
 * its installed providers by sign-in state. Before its first probe reaches
 * this machine, it says so.
 */
export function MachineCapabilitySummary({
  capabilities,
}: {
  capabilities: NodeCapabilities | null;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  if (!capabilities) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("settings.machines.peers.capabilities.unknown", "What it can run is not known yet.")}
      </p>
    );
  }
  const summary = summarizeProviders(capabilities);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {capabilities.can_execute ? (
        <CapabilityState
          tone="ready"
          label={t("settings.machines.peers.capabilities.canExecute", "Runs agents")}
        />
      ) : (
        <CapabilityState
          tone="off"
          label={t("settings.machines.peers.capabilities.cannotExecute", "Does not run agents")}
        />
      )}
      {summary.connected > 0 ? (
        <CapabilityState
          tone="ready"
          label={t("settings.machines.peers.capabilities.connected", {
            count: summary.connected,
            defaultValue_one: "{{count, number}} provider signed in",
            defaultValue_other: "{{count, number}} providers signed in",
          })}
        />
      ) : null}
      {summary.notConnected > 0 ? (
        <CapabilityState
          tone="action"
          label={t("settings.machines.peers.capabilities.notConnected", {
            count: summary.notConnected,
            defaultValue_one: "{{count, number}} signed out",
            defaultValue_other: "{{count, number}} signed out",
          })}
        />
      ) : null}
      {summary.unknown > 0 ? (
        <CapabilityState
          tone="unknown"
          label={t("settings.machines.peers.capabilities.unknownSignIn", {
            count: summary.unknown,
            defaultValue_one: "{{count, number}} sign-in unknown",
            defaultValue_other: "{{count, number}} sign-ins unknown",
          })}
        />
      ) : null}
      {summary.connected + summary.notConnected + summary.unknown === 0 ? (
        <CapabilityState
          tone="off"
          label={t("settings.machines.peers.capabilities.noProvider", "No provider installed")}
        />
      ) : null}
    </div>
  );
}
