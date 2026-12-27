import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import type { SeasonEvent } from "@/lib/season/season-events";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { SeasonEffects } from "./SeasonEffects";

const state = vi.hoisted(() => ({
  event: null as SeasonEvent | null,
  enabled: true,
  animated: true,
}));

vi.mock("@/lib/season/season-events", () => ({ useSeasonEvent: () => state.event }));
vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({ enabled: state.enabled }),
}));
vi.mock("@/lib/animations/animations-setting", () => ({
  useAnimationsEnabled: () => ({ enabled: state.animated }),
}));

describe("SeasonEffects", () => {
  beforeEach(() => {
    Object.assign(state, { event: TEST_SEASON_EVENT, enabled: true, animated: true });
  });

  it("draws the current event's effect while the mode is on", () => {
    render(<SeasonEffects />);
    expect(screen.getByTestId("season-effect")).toHaveAttribute("data-animated", "true");
  });

  it("tells the effect to stay still when animations are off", () => {
    state.animated = false;
    render(<SeasonEffects />);
    expect(screen.getByTestId("season-effect")).toHaveAttribute("data-animated", "false");
  });

  it("draws nothing while the mode is off", () => {
    state.enabled = false;
    const { container } = render(<SeasonEffects />);
    expect(container).toBeEmptyDOMElement();
  });

  it("draws nothing outside an event, even with the mode left on", () => {
    state.event = null;
    const { container } = render(<SeasonEffects />);
    expect(container).toBeEmptyDOMElement();
  });
});
