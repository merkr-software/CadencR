import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { SidebarCollapsedChrome } from "./SidebarCollapsedChrome";

const season = vi.hoisted(() => ({ toggle: vi.fn() }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useDockedSidebar", () => ({ useDockedSidebar: () => false }));
vi.mock("@/lib/season/season-events", () => ({ useSeasonEvent: () => TEST_SEASON_EVENT }));
vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({
    enabled: true,
    setEnabled: vi.fn(),
    toggle: season.toggle,
    isLoading: false,
    isSaving: false,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: unknown; to: string }) => {
    const React = require("react");
    return React.createElement("a", { href: to }, children);
  },
}));

beforeEach(() => {
  season.toggle.mockClear();
});

describe("SidebarCollapsedChrome on the desktop without a rail", () => {
  it("offers the season-mode toggle right after Settings, among the titlebar actions", async () => {
    useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, rail: "none" } });
    const { user } = render(<SidebarCollapsedChrome visible onExpand={vi.fn()} />);
    const toggle = screen.getByRole("button", { name: "Turn off season mode" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: "Settings" }).nextElementSibling).toBe(toggle);
    await user.click(toggle);
    expect(season.toggle).toHaveBeenCalledTimes(1);
  });

  it("leaves the actions to the rail when there is one", () => {
    useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, rail: "projects" } });
    render(<SidebarCollapsedChrome visible onExpand={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /season mode/i })).toBeNull();
  });

  it("leaves no sidebar controls in the titlebar in Zen mode", () => {
    useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, rail: "zen" } });
    render(<SidebarCollapsedChrome visible onExpand={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
  });
});
