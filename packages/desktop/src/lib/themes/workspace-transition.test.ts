// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRACULA_THEME } from "./dracula";
import {
  applyWorkspaceTheme,
  beginWorkspaceThemePreview,
  commitWorkspaceThemePreview,
} from "./workspace-transition";

describe("workspace palette fade", () => {
  const root = document.documentElement;
  let palette: HTMLStyleElement;

  beforeEach(() => {
    palette = document.createElement("style");
    palette.textContent = `
      :root[data-theme="one-dark"] { --background: #273245; }
      :root[data-theme="monokai"] { --background: #1a271a; }
      :root[data-theme="carbon-owl"] { --background: #161818; }
    `;
    document.head.append(palette);
    root.dataset.theme = "one-dark";
    root.dataset.animations = "on";
    vi.stubGlobal("CSS", { registerProperty: vi.fn() });
  });

  afterEach(() => {
    palette.remove();
    delete root.dataset.theme;
    delete root.dataset.animations;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("applies the new theme immediately and animates between the two palettes", () => {
    const animate = vi.spyOn(root, "animate");

    expect(applyWorkspaceTheme("monokai", true, undefined)).toBeDefined();
    expect(root.dataset.theme).toBe("monokai");
    expect(animate).toHaveBeenCalledWith(
      [
        expect.objectContaining({ "--background": "#273245" }),
        expect.objectContaining({ "--background": "#1a271a" }),
      ],
      { duration: 220, easing: "ease" },
    );
  });

  it("starts a second switch from the visible palette and cancels the earlier fade", () => {
    const animate = vi.spyOn(root, "animate");
    const first = applyWorkspaceTheme("monokai", true, undefined)!;
    const cancel = vi.spyOn(first, "cancel").mockImplementation(() => {
      root.style.removeProperty("--background");
    });
    root.style.setProperty("--background", "#223133");

    applyWorkspaceTheme("carbon-owl", true, first);

    expect(cancel).toHaveBeenCalledOnce();
    expect(animate.mock.calls[1]?.[0]).toEqual([
      expect.objectContaining({ "--background": "#223133" }),
      expect.objectContaining({ "--background": "#161818" }),
    ]);
  });

  it("commits a theme already blended by a swipe without starting another fade", async () => {
    const animate = vi.spyOn(root, "animate");
    const preview = beginWorkspaceThemePreview(DRACULA_THEME)!;
    const animation = animate.mock.results[0]?.value;

    expect(root.dataset.theme).toBe("one-dark");
    expect(animation.currentTime).toBe(0);
    expect(animate.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ "--background": "#273245" }),
      expect.objectContaining({ "--background": DRACULA_THEME.cssVars?.["--background"] }),
    ]);

    preview.paint(1);
    expect(animation.currentTime).toBe(1);
    commitWorkspaceThemePreview("dracula", () => {
      expect(applyWorkspaceTheme("dracula", true, undefined)).toBeUndefined();
    });
    const cancelled = expect(animation.finished).rejects.toHaveProperty("name", "AbortError");
    preview.cancel();
    await cancelled;

    expect(root.dataset.theme).toBe("dracula");
    expect(animate).toHaveBeenCalledOnce();
    expect(applyWorkspaceTheme("monokai", true, undefined)).toBeDefined();
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it.each([
    { animations: "on", workspaceChanged: false },
    { animations: "off", workspaceChanged: true },
  ])(
    "applies directly with $animations animations and workspaceChanged=$workspaceChanged",
    ({ animations, workspaceChanged }) => {
      root.dataset.animations = animations;
      const animate = vi.spyOn(root, "animate");

      expect(applyWorkspaceTheme("monokai", workspaceChanged, undefined)).toBeUndefined();
      expect(root.dataset.theme).toBe("monokai");
      expect(animate).not.toHaveBeenCalled();
    },
  );
});
