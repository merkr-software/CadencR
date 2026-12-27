import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@/test-utils";
import type { SeasonEvent } from "@/lib/season/season-events";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { usePaletteCommands, type PaletteCommandContext } from "./usePaletteCommands";

const season = vi.hoisted(() => ({
  event: null as SeasonEvent | null,
  toggle: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: "/" } }),
}));
vi.mock("@/hooks/usePluginPages", () => ({ useOpenablePluginPages: () => [] }));
vi.mock("@/lib/season/season-events", () => ({
  useSeasonEvent: () => season.event,
  seasonEventAt: () => season.event,
}));
vi.mock("@/lib/season/season-setting", () => ({ useSeasonModeToggle: () => season.toggle }));

const CONTEXT: PaletteCommandContext = {
  activeProjectId: null,
  activeFeatureId: null,
  projects: [],
  createConversation: vi.fn(),
  addProject: vi.fn(),
  installCli: vi.fn(),
};

describe("season-mode palette command", () => {
  it("is listed under View during an event and flips the mode when run", async () => {
    season.event = TEST_SEASON_EVENT;
    const { result } = renderHook(() => usePaletteCommands(CONTEXT));
    const command = result.current.all.find(({ id }) => id === "toggle-season-mode");
    expect(command).toMatchObject({ title: "Toggle season mode", group: "View" });
    expect(command?.keywords).toContain("autumn");
    await command?.run?.();
    expect(season.toggle).toHaveBeenCalledTimes(1);
  });

  it("is absent outside an event", () => {
    season.event = null;
    const { result } = renderHook(() => usePaletteCommands(CONTEXT));
    expect(result.current.all.some(({ id }) => id === "toggle-season-mode")).toBe(false);
  });
});
