// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useLayoutFullscreenStore } from "@/stores/layout-fullscreen-store";

const setting = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("@/hooks/useSetting", () => ({
  useSetting: () => ({ value: setting.value }),
}));

import { useFullscreenConversationScope } from "./useFullscreenConversationScope";

function renderScope(initial: number | null) {
  return renderHook(
    ({ featureId, isMobile }) => useFullscreenConversationScope(featureId, isMobile),
    { initialProps: { featureId: initial, isMobile: false } },
  );
}

describe("useFullscreenConversationScope", () => {
  beforeEach(() => {
    setting.value = null;
    useLayoutFullscreenStore.setState({ active: true });
  });

  it("leaves fullscreen when another conversation opens", () => {
    const view = renderScope(1);
    expect(useLayoutFullscreenStore.getState().active).toBe(true);
    view.rerender({ featureId: 2, isMobile: false });
    expect(useLayoutFullscreenStore.getState().active).toBe(false);
  });

  it("keeps fullscreen through a page without a conversation and back", () => {
    const view = renderScope(1);
    view.rerender({ featureId: null, isMobile: false });
    view.rerender({ featureId: 1, isMobile: false });
    expect(useLayoutFullscreenStore.getState().active).toBe(true);
    // The conversation opened after that detour is still a switch.
    view.rerender({ featureId: null, isMobile: false });
    view.rerender({ featureId: 3, isMobile: false });
    expect(useLayoutFullscreenStore.getState().active).toBe(false);
  });

  it("keeps fullscreen entered off a conversation when one opens", () => {
    const view = renderScope(null);
    view.rerender({ featureId: 4, isMobile: false });
    expect(useLayoutFullscreenStore.getState().active).toBe(true);
  });

  it("keeps fullscreen across conversations when the setting says so", () => {
    setting.value = "true";
    const view = renderScope(1);
    view.rerender({ featureId: 2, isMobile: false });
    expect(useLayoutFullscreenStore.getState().active).toBe(true);
    act(() => useLayoutFullscreenStore.getState().toggle());
    expect(useLayoutFullscreenStore.getState().active).toBe(false);
  });

  it("leaves fullscreen when the window narrows to phone width", () => {
    const view = renderScope(1);
    view.rerender({ featureId: 1, isMobile: true });
    expect(useLayoutFullscreenStore.getState().active).toBe(false);
  });
});
