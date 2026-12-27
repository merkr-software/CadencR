import { Leaf } from "lucide-react";
import type { SeasonEvent } from "@/lib/season/season-events";

/** A season event for tests: the app ships none between two events. */
export const TEST_SEASON_EVENT: SeasonEvent = {
  id: "harvest",
  start: { month: 10, day: 20 },
  end: { month: 11, day: 2 },
  icon: Leaf,
  Effects: ({ animated }) => <div data-testid="season-effect" data-animated={animated} />,
  copy: () => ({
    description: "Leaves fall over any theme.",
    inviteTitle: "Some leaves in Cadencr?",
    inviteDescription: "Season mode adds falling leaves.",
    keywords: ["autumn", "leaves"],
  }),
};
