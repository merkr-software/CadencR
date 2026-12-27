import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { SeasonModeToggle } from "./SeasonModeToggle";

const season = vi.hoisted(() => ({ enabled: false }));

vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({
    enabled: season.enabled,
    setEnabled: vi.fn(),
    isLoading: false,
    isSaving: false,
  }),
  useSeasonIntensity: () => ({
    intensity: 3,
    setIntensity: vi.fn(),
    isLoading: false,
    isSaving: false,
  }),
}));

beforeEach(() => {
  season.enabled = false;
});

describe("SeasonModeToggle", () => {
  it("keeps the reglette out of the way while the mode is off", () => {
    render(<SeasonModeToggle />);
    expect(screen.getByRole("switch")).toBeInTheDocument();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  it("reaches the snowfall reglette without a pointer once the mode is on", () => {
    season.enabled = true;
    render(<SeasonModeToggle />);
    expect(screen.getByText("Snowfall")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Snowfall" })).toBeInTheDocument();
  });
});
