import type { ReactElement } from "react";
import { createLazyFileRoute } from "@tanstack/react-router";
import { PluginPageView } from "@/components/plugin-pages/PluginPageView";

export const Route = createLazyFileRoute("/pages/$pluginId")({
  component: PluginPageRoute,
});

function PluginPageRoute(): ReactElement {
  const { pluginId } = Route.useParams();
  return <PluginPageView key={pluginId} pluginId={pluginId} />;
}
