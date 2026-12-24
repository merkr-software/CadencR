import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@/test-utils";
import { usePaletteCommands, type PaletteCommandContext } from "./usePaletteCommands";

const season = vi.hoisted(() => ({ toggle: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: "/" } }),
}));
vi.mock("@/hooks/usePluginPages", () => ({ useOpenablePluginPages: () => [] }));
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
  it("is listed under View and flips the mode when run", async () => {
    const { result } = renderHook(() => usePaletteCommands(CONTEXT));
    const command = result.current.all.find(({ id }) => id === "toggle-season-mode");
    expect(command).toMatchObject({ title: "Toggle season mode", group: "View" });
    expect(command?.keywords).toContain("snow");
    await command?.run?.();
    expect(season.toggle).toHaveBeenCalledTimes(1);
  });
});
