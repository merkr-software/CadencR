import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { SeasonEffects } from "./SeasonEffects";

let mockSeasonEnabled = false;
let mockAnimationsEnabled = true;

vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({ enabled: mockSeasonEnabled, setEnabled: vi.fn(), isLoading: false }),
  useSeasonIntensity: () => ({
    intensity: 3,
    setIntensity: vi.fn(),
    isLoading: false,
    isSaving: false,
  }),
}));

vi.mock("@/lib/animations/animations-setting", () => ({
  useAnimationsEnabled: () => ({ enabled: mockAnimationsEnabled }),
}));

vi.mock("@/components/season/SeasonGarland", () => ({
  SeasonGarland: () => <div data-testid="season-garland" />,
}));

describe("SeasonEffects", () => {
  beforeEach(() => {
    mockSeasonEnabled = false;
    mockAnimationsEnabled = true;
    // jsdom has no canvas backend; the overlay must treat a null context as
    // "render nothing" rather than crash.
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value: () => null,
      configurable: true,
    });
  });

  it("renders nothing while the season mode is off", () => {
    const { container } = render(<SeasonEffects />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the garland and the snow canvas when enabled", () => {
    mockSeasonEnabled = true;
    const { container } = render(<SeasonEffects />);
    expect(screen.getByTestId("season-garland")).toBeInTheDocument();
    expect(container.querySelector("canvas.season-snow-canvas")).toBeInTheDocument();
  });

  it("keeps the garland but skips the snowfall canvas when animations are off", () => {
    mockSeasonEnabled = true;
    mockAnimationsEnabled = false;
    const { container } = render(<SeasonEffects />);
    expect(screen.getByTestId("season-garland")).toBeInTheDocument();
    expect(container.querySelector("canvas.season-snow-canvas")).not.toBeInTheDocument();
  });
});
