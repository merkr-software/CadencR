import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import type { SeasonEvent } from "@/lib/season/season-events";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { settingsNavGroups } from "./settings-catalog";
import { SeasonModeToggle } from "./SeasonModeToggle";

const season = vi.hoisted(() => ({ event: null as SeasonEvent | null, setEnabled: vi.fn() }));

vi.mock("@/lib/season/season-events", () => ({
  useSeasonEvent: () => season.event,
  seasonEventAt: () => season.event,
}));
vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({
    enabled: false,
    setEnabled: season.setEnabled,
    isLoading: false,
    isSaving: false,
  }),
}));

const searchEntry = () =>
  settingsNavGroups((_key, english) => english)
    .flatMap(({ pages }) => pages)
    .flatMap(({ entries }) => entries)
    .find(({ label }) => label === "Season mode");

describe("SeasonModeToggle", () => {
  beforeEach(() => season.setEnabled.mockClear());

  it("describes the current event, is searchable and turns the mode on", async () => {
    season.event = TEST_SEASON_EVENT;
    const { user } = render(<SeasonModeToggle />);
    expect(screen.getByText("Leaves fall over any theme.")).toBeInTheDocument();
    expect(searchEntry()?.keywords).toContain("autumn");
    await user.click(screen.getByRole("switch", { name: /Season mode/ }));
    expect(season.setEnabled).toHaveBeenCalledWith(true);
  });

  it("is absent outside an event, from the page and from the search", () => {
    season.event = null;
    const { container } = render(<SeasonModeToggle divided />);
    expect(container).toBeEmptyDOMElement();
    expect(searchEntry()).toBeUndefined();
  });
});
