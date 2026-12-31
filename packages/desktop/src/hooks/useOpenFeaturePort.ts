import { useCallback } from "react";
import type { Feature } from "@/api/generated";
import { portUrl } from "@/lib/feature-ports";
import { openLink } from "@/lib/link-routing";

/**
 * Opens a dev server's port in a conversation's own browser pane. `openLink`
 * falls back to the system browser off the desktop shell.
 */
export function openFeaturePort(featureId: number, port: number): void {
  void openLink(portUrl(port), {
    target: "cadencr",
    scopeId: featureId,
    cookieMode: "normal",
    domains: [],
  });
}

/**
 * Opens a conversation's dev-server port in that conversation's browser pane.
 * Browser tabs are scoped per feature, so a port opened from another
 * conversation's row would land in a pane the user isn't looking at; the
 * conversation is opened first.
 */
export function useOpenFeaturePort(
  feature: Feature,
  onNavigate: (feature: Feature) => void,
): (port: number) => void {
  return useCallback(
    (port: number): void => {
      onNavigate(feature);
      openFeaturePort(feature.id, port);
    },
    [feature, onNavigate],
  );
}
