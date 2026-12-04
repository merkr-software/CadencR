import { useEffect } from "react";
import {
  useSettledWorkspaceActive,
  useWorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import type { UseWebSocketSessionReturn } from "./useWebSocketSession";

type SessionConfigSource = Pick<
  UseWebSocketSessionReturn,
  | "runtimeConfigReady"
  | "sessionConfigSupported"
  | "sessionConfigLoading"
  | "sessionConfigError"
  | "requestSessionConfig"
>;

/** A saved resume id survives the runtime; only a live binding or stream can make config.get useful. */
export function useSessionConfigLoader(ws: SessionConfigSource): void {
  const activity = useWorkspaceActivity();
  const active = useSettledWorkspaceActive();
  useEffect(() => {
    if (
      active &&
      activity.isActive() &&
      ws.runtimeConfigReady &&
      ws.sessionConfigSupported === null &&
      !ws.sessionConfigLoading &&
      !ws.sessionConfigError
    ) {
      void ws.requestSessionConfig();
    }
  }, [
    active,
    activity,
    ws.requestSessionConfig,
    ws.runtimeConfigReady,
    ws.sessionConfigError,
    ws.sessionConfigLoading,
    ws.sessionConfigSupported,
  ]);
}
