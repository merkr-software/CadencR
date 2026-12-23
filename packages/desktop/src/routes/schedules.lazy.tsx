import { type ReactElement } from "react";
import { createLazyFileRoute } from "@tanstack/react-router";
import { SchedulesView } from "@/components/schedules/SchedulesView";
import { actionTargetFromSearch } from "@/lib/schedules/action-link";
import { useTrackFeature } from "@/lib/feature-usage";

export const Route = createLazyFileRoute("/schedules")({
  component: SchedulesRoute,
});

function SchedulesRoute(): ReactElement {
  const search = Route.useSearch();
  useTrackFeature("schedules_page");
  return <SchedulesView actionPreset={actionTargetFromSearch(search)} />;
}
