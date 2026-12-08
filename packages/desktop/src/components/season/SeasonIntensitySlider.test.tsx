import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { SeasonIntensitySlider } from "./SeasonIntensitySlider";

const season = vi.hoisted(() => ({
  intensity: 3,
  isLoading: false,
  isSaving: false,
  setIntensity: vi.fn(),
}));

vi.mock("@/lib/season/season-setting", () => ({
  useSeasonIntensity: () => ({
    intensity: season.intensity,
    setIntensity: season.setIntensity,
    isLoading: season.isLoading,
    isSaving: season.isSaving,
  }),
}));

beforeEach(() => {
  season.intensity = 3;
  season.isLoading = false;
  season.isSaving = false;
  season.setIntensity.mockClear();
});

describe("SeasonIntensitySlider", () => {
  it("names the step the snow is on", () => {
    render(<SeasonIntensitySlider />);
    expect(screen.getByText("Snowfall")).toBeInTheDocument();
    expect(screen.getByText("Steady snow")).toBeInTheDocument();
  });

  it("renames itself with the step, from a flurry to a blizzard", () => {
    season.intensity = 1;
    const { unmount } = render(<SeasonIntensitySlider />);
    expect(screen.getByText("Light flurry")).toBeInTheDocument();
    unmount();
    season.intensity = 5;
    render(<SeasonIntensitySlider />);
    expect(screen.getByText("Canadian blizzard")).toBeInTheDocument();
  });

  it("speaks the step's name instead of its number", () => {
    render(<SeasonIntensitySlider />);
    const thumb = screen.getByRole("slider", { name: "Snowfall" });
    expect(thumb).toHaveAttribute("aria-valuetext", "Steady snow");
  });

  it("writes the step the keyboard lands on", async () => {
    const { user } = render(<SeasonIntensitySlider />);
    screen.getByRole("slider", { name: "Snowfall" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(season.setIntensity).toHaveBeenLastCalledWith(4);
  });

  it("writes nothing when the step cannot move any further", async () => {
    season.intensity = 5;
    const { user } = render(<SeasonIntensitySlider />);
    screen.getByRole("slider", { name: "Snowfall" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(season.setIntensity).not.toHaveBeenCalled();
  });
});
