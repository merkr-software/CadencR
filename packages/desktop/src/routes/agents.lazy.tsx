import { useEffect, type ReactElement } from "react";
import { createLazyFileRoute, useNavigate } from "@tanstack/react-router";
import { AgentsView } from "@/components/agents-view/AgentsView";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useTrackFeature } from "@/lib/feature-usage";

export const Route = createLazyFileRoute("/agents")({
  component: AgentsRoute,
});

/**
 * Conversations side by side are a desktop surface that makes no sense on a
 * phone: there, "Agents" is the inbox on the home page, so the phone layout is
 * sent to `#/` (one inbox, one implementation).
 */
function AgentsRoute(): ReactElement | null {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  useTrackFeature("agents_page", !isMobile);
  useEffect(() => {
    if (isMobile) void navigate({ to: "/", replace: true });
  }, [isMobile, navigate]);

  if (isMobile) return null;
  return <AgentsView />;
}
