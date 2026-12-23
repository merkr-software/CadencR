// @vitest-environment jsdom

import { act, fireEvent, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { SidebarWorkspacesProvider } from "@/components/SidebarWorkspacesProvider";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { slideSidebarWorkspace } from "@/lib/sidebar-workspace-transition";

vi.mock("@/hooks/useSetting", () => ({
  useSetting: () => ({
    isFetched: true,
    isSaving: false,
    value: JSON.stringify({
      workspaces: [
        { id: "default", name: "Default" },
        { id: "terrain", name: "Terrain" },
        { id: "studio", name: "Studio" },
      ],
      projectWorkspaceIds: {},
    }),
  }),
}));

vi.mock("@/lib/sidebar-workspace-transition", () => ({ slideSidebarWorkspace: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(slideSidebarWorkspace).mockReset();
});

it("commits the settled swipe immediately and ignores a pending click transition", () => {
  const updates: Array<() => void> = [];
  vi.mocked(slideSidebarWorkspace).mockImplementation((_direction, update) => {
    updates.push(update);
    return undefined;
  });
  const { result } = renderHook(useSidebarWorkspaces, { wrapper: SidebarWorkspacesProvider });

  act(() => result.current.setActiveWorkspace("terrain"));
  expect(updates).toHaveLength(1);
  expect(result.current.activeWorkspace.id).toBe("default");

  act(() => result.current.setActiveWorkspace("studio", { animate: false }));
  expect(result.current.activeWorkspace.id).toBe("studio");
  act(() => updates.forEach((update) => update()));

  expect(updates).toHaveLength(1);
  expect(result.current.activeWorkspace.id).toBe("studio");
});

it("cycles from the keyboard and animates each wrap in its shortcut's direction", () => {
  vi.mocked(slideSidebarWorkspace).mockImplementation((_direction, update) => {
    update();
    return undefined;
  });
  const { result } = renderHook(useSidebarWorkspaces, { wrapper: SidebarWorkspacesProvider });
  const press = (arrow: "ArrowLeft" | "ArrowRight", repeat = false) => {
    fireEvent.keyDown(document.body, {
      key: arrow,
      code: arrow,
      metaKey: true,
      altKey: true,
      shiftKey: true,
      repeat,
    });
  };

  press("ArrowLeft");
  expect(result.current.activeWorkspace.id).toBe("studio");
  press("ArrowLeft", true);
  expect(result.current.activeWorkspace.id).toBe("studio");
  press("ArrowRight");
  expect(result.current.activeWorkspace.id).toBe("default");
  expect(vi.mocked(slideSidebarWorkspace).mock.calls.map(([direction]) => direction)).toEqual([
    -1, 1,
  ]);
});
