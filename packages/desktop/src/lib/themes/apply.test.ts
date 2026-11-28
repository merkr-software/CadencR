// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyHaloAppearance,
  applyThemeToDocument,
  readPersistedTheme,
  writePersistedThemeSettings,
} from "./apply";
import { setUserThemes } from "./user-registry";
import { chromeOf } from "./chrome";
import { FROST_DARK_THEME } from "./frost-dark";
import { getTheme } from "./registry";
import { DEFAULT_HALO_OVERRIDE } from "./halo-override";

describe("theme paint hint", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-appearance");
    document.documentElement.removeAttribute("data-texture-base");
    document.documentElement.style.removeProperty("--ambient-base");
    document.documentElement.removeAttribute("data-halo-fallback");
    document.documentElement.style.removeProperty("--ambient-veil-opacity");
    document.documentElement.style.removeProperty("--ambient-veil-strength");
    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  it("sets data-theme and data-appearance on the document", () => {
    applyThemeToDocument("aurora");
    expect(document.documentElement.dataset.theme).toBe("aurora");
    expect(document.documentElement.dataset.appearance).toBe("light");

    applyThemeToDocument("dracula");
    expect(document.documentElement.dataset.theme).toBe("dracula");
    expect(document.documentElement.dataset.appearance).toBe("dark");
  });

  it("publishes the theme's chassis and tab style for the stylesheets", () => {
    applyThemeToDocument("cadencr-dark");
    expect(document.documentElement.dataset.chassis).toBe("rail");
    expect(document.documentElement.dataset.tabs).toBe("segmented");

    // A theme that declares no chrome gets the plain default, and must not
    // inherit the shape of whatever was applied before it.
    applyThemeToDocument("dracula");
    expect(document.documentElement.dataset.chassis).toBe("flat");
    expect(document.documentElement.dataset.tabs).toBe("underline");
  });

  it("hands the backdrop root to a texture that declares an opaque base", () => {
    // Frost's base is what makes `backdrop-filter` paint: the backdrop root has
    // to be opaque, so the color has to reach `<html>` itself.
    applyThemeToDocument("frost-dark");
    expect(document.documentElement.dataset.textureBase).toBe("on");
    expect(document.documentElement.style.getPropertyValue("--ambient-base")).not.toBe("");

    applyThemeToDocument("dracula");
    expect(document.documentElement.dataset.textureBase).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--ambient-base")).toBe("");
  });

  it("never hands the backdrop root to a texture that has no opaque base", () => {
    // Otherwise `body` loses its background to make room for a color that was
    // never set, and the canvas shows through as the browser default white.
    const frost = chromeOf(FROST_DARK_THEME);
    setUserThemes([
      {
        ...FROST_DARK_THEME,
        id: "user:halos-only",
        chrome: { ...frost, texture: { ...frost.texture, base: null } },
      },
    ]);

    applyThemeToDocument("user:halos-only");
    expect(document.documentElement.dataset.textureBase).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--ambient-base")).toBe("");
    setUserThemes([]);
  });

  it("publishes the fallback base and its calibrated veil alpha", () => {
    applyThemeToDocument("one-dark");
    applyHaloAppearance(getTheme("one-dark"), {
      ...DEFAULT_HALO_OVERRIDE,
      enabled: true,
    });

    const root = document.documentElement;
    expect(root.hasAttribute("data-halo-fallback")).toBe(true);
    expect(root.style.getPropertyValue("--ambient-base")).not.toBe("");
    expect(root.style.getPropertyValue("--ambient-veil-opacity")).toBe("0.55");
  });

  it("clears the fallback material when the next theme uses its authored texture", () => {
    applyHaloAppearance(getTheme("one-dark"), {
      ...DEFAULT_HALO_OVERRIDE,
      enabled: true,
    });
    applyThemeToDocument("frost-dark");
    applyHaloAppearance(FROST_DARK_THEME, DEFAULT_HALO_OVERRIDE);

    const root = document.documentElement;
    expect(root.hasAttribute("data-halo-fallback")).toBe(false);
    expect(root.style.getPropertyValue("--ambient-veil-opacity")).toBe("");
    expect(root.style.getPropertyValue("--ambient-veil-strength")).toBe("");
  });

  it("resolves the cached light system theme before React mounts", () => {
    writePersistedThemeSettings({
      followSystem: true,
      manualTheme: "dracula",
      systemLightTheme: "aurora",
      systemDarkTheme: "dracula",
    });

    expect(readPersistedTheme()).toBe("aurora");
  });

  it("resolves the cached dark system theme before React mounts", () => {
    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    writePersistedThemeSettings({
      followSystem: true,
      manualTheme: "aurora",
      systemLightTheme: "aurora",
      systemDarkTheme: "dracula",
    });

    expect(readPersistedTheme()).toBe("dracula");
  });

  it("matches the theme-color meta to the page background", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#131416";
    document.head.append(meta);
    const root = document.documentElement;
    try {
      // A theme without a texture: its --background (set inline here, as the
      // test DOM resolves no theme stylesheet).
      root.style.setProperty("--background", "#fafafa");
      applyThemeToDocument("aurora");
      expect(meta.content).toBe("#fafafa");
      // A texture's opaque base wins, as for the status-bar sampler.
      applyThemeToDocument(FROST_DARK_THEME.id);
      expect(meta.content).toBe(chromeOf(FROST_DARK_THEME).texture.base);
    } finally {
      meta.remove();
      root.style.removeProperty("--background");
    }
  });
});
