import { useMemo } from "react";
import type {
  RuntimeProviderOption,
  RuntimeProviderModeOption,
  RuntimeProviderAccessModeOption,
} from "@/api/agentRuntime";
import type { UseWebSocketSessionReturn } from "@/hooks/useWebSocketSession";
import {
  sessionAccessModes,
  restrictPermissionModesToSession,
} from "@/lib/host-rendered-config-options";

type WsSession = Pick<UseWebSocketSessionReturn, "boundModes" | "sessionConfig">;
const EMPTY_PROVIDER_MODES: readonly RuntimeProviderModeOption[] = [];
const EMPTY_PROVIDER_ACCESS_MODES: readonly RuntimeProviderAccessModeOption[] = [];

export function useSessionModes(
  ws: WsSession,
  providerId: string,
  provider?: RuntimeProviderOption,
) {
  const declared = ws.boundModes?.id === providerId ? ws.boundModes : provider;
  const modes = declared?.modes ?? EMPTY_PROVIDER_MODES;
  const access = declared?.access_modes ?? EMPTY_PROVIDER_ACCESS_MODES;
  return useMemo(
    () => ({
      providerModes: restrictPermissionModesToSession(modes, ws.sessionConfig),
      providerAccessModes: sessionAccessModes(access, ws.sessionConfig),
    }),
    [modes, access, ws.sessionConfig],
  );
}
