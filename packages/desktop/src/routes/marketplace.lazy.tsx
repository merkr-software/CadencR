import { createLazyFileRoute } from "@tanstack/react-router";
import { AgentExtensionActionsProvider } from "@/components/marketplace/agent/AgentExtensionActions";
import { MarketplaceProvider } from "@/components/marketplace/MarketplaceContext";
import { MarketplaceStage } from "@/components/marketplace/MarketplaceStage";
import { useTrackFeature } from "@/lib/feature-usage";

export const Route = createLazyFileRoute("/marketplace")({
  component: MarketplaceLayout,
});

/** One provider above the list and detail pages, so in-flight changes survive navigation. */
function MarketplaceLayout(): React.JSX.Element {
  useTrackFeature("marketplace_page");
  return (
    <MarketplaceProvider>
      <AgentExtensionActionsProvider>
        <MarketplaceStage />
      </AgentExtensionActionsProvider>
    </MarketplaceProvider>
  );
}
