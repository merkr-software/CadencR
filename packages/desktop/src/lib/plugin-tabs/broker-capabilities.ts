import { METHOD_NAMES } from "@cadencr/tab-sdk/protocol";

import type { BrokerRuntime } from "./broker-runtime";

/** Every method this guest may use, plus the scopes the grant carries. */
export async function brokerCapabilities(
  runtime: BrokerRuntime,
  hasAppearance: boolean,
): Promise<string[]> {
  const { plugin } = runtime;
  const declared: Partial<Record<string, boolean>> = {
    hello: false,
    "net.fetch": plugin.networked,
    "exec.run": plugin.hasCommands,
    "exec.start": plugin.keepsCommandsRunning,
    "exec.list": plugin.keepsCommandsRunning,
    "exec.stop": plugin.keepsCommandsRunning,
    "backend.request": plugin.hasBackend,
    "backend.subscribe": plugin.backendProtocol === 2,
    "backend.unsubscribe": plugin.backendProtocol === 2,
    "backend.ack": plugin.backendProtocol === 2,
    "conversations.prepare": runtime.page !== null,
    "conversations.open": runtime.page !== null,
    "ui.openSettings": runtime.page !== null,
    "ui.setIndicators": runtime.surface === "tab",
  };
  const available = [
    ...METHOD_NAMES.filter((method) => declared[method] ?? true),
    "surface.identity",
    "surface.focus",
    ...(hasAppearance ? ["editor.appearance"] : []),
  ];
  try {
    return [...available, ...(await runtime.grant.get()).scopes];
  } catch {
    // No grant (the tab is off for this project): the handshake still
    // succeeds, and each API call reports the actual refusal.
    return available;
  }
}
