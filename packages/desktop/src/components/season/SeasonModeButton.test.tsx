import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { SeasonModeButton } from "./SeasonModeButton";

const season = vi.hoisted(() => ({
  enabled: false,
  isLoading: false,
  isSaving: false,
  toggle: vi.fn(),
}));

vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({
    enabled: season.enabled,
    setEnabled: vi.fn(),
    toggle: season.toggle,
    isLoading: season.isLoading,
    isSaving: season.isSaving,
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
  season.isLoading = false;
  season.isSaving = false;
  season.toggle.mockClear();
});

describe("SeasonModeButton", () => {
  it("shows the write in flight instead of the snowflake", () => {
    season.isSaving = true;
    render(<SeasonModeButton />);
    const button = screen.getByRole("button", { name: "Turn on season mode (holiday snow)" });
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector(".animate-spin")).not.toBeNull();
    expect(button.querySelector(".lucide-snowflake")).toBeNull();
  });

  it("keeps the snowflake, lit, once the write landed", () => {
    season.enabled = true;
    render(<SeasonModeButton />);
    const button = screen.getByRole("button", { name: "Turn off season mode" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.querySelector(".lucide-snowflake")).not.toBeNull();
    expect(button.querySelector(".animate-spin")).toBeNull();
  });

  it("renders both appearances with the shared button", () => {
    const { unmount } = render(<SeasonModeButton />);
    expect(screen.getByRole("button", { name: /season mode/ })).toHaveAttribute(
      "data-slot",
      "button",
    );
    unmount();
    render(<SeasonModeButton appearance="icon" />);
    expect(screen.getByRole("button", { name: /season mode/ })).toHaveAttribute(
      "data-slot",
      "button",
    );
  });

  it("slides the snowfall reglette out above the button once the mode is on", async () => {
    season.enabled = true;
    const { user } = render(<SeasonModeButton />);
    expect(screen.queryByRole("slider", { name: "Snowfall" })).not.toBeInTheDocument();
    await user.hover(screen.getByRole("button", { name: "Turn off season mode" }));
    expect(await screen.findByRole("slider", { name: "Snowfall" })).toBeInTheDocument();
  });

  it("offers no reglette while the mode is off", async () => {
    const { user } = render(<SeasonModeButton />);
    await user.hover(screen.getByRole("button", { name: /season mode/ }));
    expect(screen.queryByRole("slider", { name: "Snowfall" })).not.toBeInTheDocument();
  });

  it("toggles the mode", async () => {
    const { user } = render(<SeasonModeButton appearance="icon" />);
    await user.click(screen.getByRole("button", { name: /season mode/ }));
    expect(season.toggle).toHaveBeenCalledTimes(1);
  });
});
