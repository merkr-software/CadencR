import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import type { SeasonEvent } from "@/lib/season/season-events";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { SeasonModeButton } from "./SeasonModeButton";

const season = vi.hoisted(() => ({
  event: null as SeasonEvent | null,
  enabled: false,
  isLoading: false,
  isSaving: false,
  toggle: vi.fn(),
}));

vi.mock("@/lib/season/season-events", () => ({ useSeasonEvent: () => season.event }));
vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({
    enabled: season.enabled,
    setEnabled: vi.fn(),
    toggle: season.toggle,
    isLoading: season.isLoading,
    isSaving: season.isSaving,
  }),
}));

beforeEach(() => {
  season.event = TEST_SEASON_EVENT;
  season.enabled = false;
  season.isLoading = false;
  season.isSaving = false;
  season.toggle.mockClear();
});

describe("SeasonModeButton", () => {
  it("is absent outside an event", () => {
    season.event = null;
    const { container } = render(<SeasonModeButton />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the write in flight instead of the event's icon", () => {
    season.isSaving = true;
    render(<SeasonModeButton />);
    const button = screen.getByRole("button", { name: "Turn on season mode" });
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector(".animate-spin")).not.toBeNull();
    expect(button.querySelector(".lucide-leaf")).toBeNull();
  });

  it("keeps the event's icon, lit, once the write landed", () => {
    season.enabled = true;
    render(<SeasonModeButton />);
    const button = screen.getByRole("button", { name: "Turn off season mode" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.querySelector(".lucide-leaf")).not.toBeNull();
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

  it("toggles the mode", async () => {
    const { user } = render(<SeasonModeButton appearance="icon" />);
    await user.click(screen.getByRole("button", { name: /season mode/ }));
    expect(season.toggle).toHaveBeenCalledTimes(1);
  });
});
