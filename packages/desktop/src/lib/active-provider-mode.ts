import type { RuntimeProviderModeOption } from "@/api/agentRuntime";
import type { AccessMode } from "@/types/access-mode";
import type { PermissionMode } from "@/types/permission-mode";
import { findProviderMode, getVisibleModes, type ProviderMode } from "./provider-modes";

/**
 * The mode to show for a session, or `null` when its provider offers no choice.
 * Full access lifts what a held mode promises (a read-only sandbox), so the
 * provider's primary mode is shown then.
 */
export function activeProviderMode({
  providerId,
  permissionMode,
  accessMode,
  enabledOptInModes = [],
  providerModes,
}: {
  providerId: string | undefined;
  permissionMode: PermissionMode | undefined;
  accessMode?: AccessMode;
  enabledOptInModes?: PermissionMode[];
  providerModes?: readonly RuntimeProviderModeOption[];
}): ProviderMode | null {
  if (!permissionMode) return null;
  const visible = getVisibleModes(providerId, enabledOptInModes, providerModes);
  if (visible.length < 2) return null;
  const mode = findProviderMode(providerId, permissionMode, providerModes);
  return mode && !(mode.heldOnly && accessMode === "fullAccess") ? mode : visible[0];
}
