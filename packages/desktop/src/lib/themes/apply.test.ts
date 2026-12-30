// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyThemeToDocument, readPersistedTheme, writePersistedThemeSettings } from "./apply";
import { setUserThemes } from "./user-registry";
import { TERMINAL_DARK_THEME, TERMINAL_LIGHT_THEME } from "./cadencr-terminal";
import { readThemeCssVars, toThemeDefinition } from "./user-theme";
import { chromeOf } from "./chrome";
import { DRACULA_THEME } from "./dracula";
import { FROST_DARK_THEME } from "./frost-dark";

describe("theme paint hint", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-appearance");
    document.documentElement.removeAttribute("data-texture-base");
    document.documentElement.style.removeProperty("--ambient-base");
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

  it.each([TERMINAL_DARK_THEME, TERMINAL_LIGHT_THEME])(
    "copies the CadencR palette with Terminal chrome for $id and clears it on exit",
    ({ id, label, appearance, swatch, chrome, xterm }) => {
      const sheet = document.createElement("style");
      sheet.textContent = ["theme-cadencr.css", "theme-chrome.css", "theme-terminal.css"]
        .map((file) => readFileSync(join(process.cwd(), "src", file), "utf8"))
        .join("\n");
      document.head.append(sheet);
      const strip = document.createElement("div");
      strip.dataset.paneTabStrip = "";
      const tab = document.createElement("button");
      tab.dataset.slot = "tabs-trigger";
      tab.dataset.state = "active";
      strip.append(tab);
      document.body.append(strip);
      try {
        const cssVars = readThemeCssVars(id);
        const brand = readThemeCssVars(`cadencr-${appearance}`);
        expect(cssVars["--background"]).toBe(swatch.background);
        expect(cssVars["--prompt-marker"]).toBe(swatch.primary);
        expect(cssVars["--tab-active-bg"]).toBeUndefined();
        expect(cssVars["--terminal-bg"]).toBe(xterm.background);
        for (const token of [
          "--foreground",
          "--sidebar",
          "--primary",
          "--editor-bg",
          "--editor-green",
          "--diff-add-bg",
        ] as const) {
          expect(cssVars[token], token).toBe(brand[token]);
        }
        const copy = toThemeDefinition("shell", { label, appearance, cssVars, chrome, xterm });
        setUserThemes([copy]);
        applyThemeToDocument(copy.id);
        const root = document.documentElement;
        const style = document.getElementById("cadencr-theme-vars");
        expect(root.dataset.chassis).toBe("terminal");
        expect(root.dataset.tabs).toBe("block");
        expect(style?.textContent).toContain(`color-scheme: ${appearance}`);
        expect(style?.textContent).toContain(`--prompt-marker: ${cssVars["--prompt-marker"]}`);
        expect(getComputedStyle(tab).backgroundColor).toBe(swatch.primary);
        expect(getComputedStyle(tab).color).toBe(cssVars["--primary-foreground"]);
        applyThemeToDocument(`cadencr-${appearance}`);
        expect(root.dataset.chassis).toBe("rail");
        expect(root.dataset.tabs).toBe("segmented");
        expect(style?.textContent).toBe("");
        // Changing just the tab style must ignore the segmented highlight,
        // which would leave white text on a white fill in CadencR Light.
        root.dataset.tabs = "block";
        expect(getComputedStyle(tab).backgroundColor).toBe(swatch.primary);
        expect(getComputedStyle(tab).color).toBe(brand["--primary-foreground"]);
      } finally {
        strip.remove();
        applyThemeToDocument("cadencr-dark");
        sheet.remove();
        setUserThemes([]);
      }
    },
  );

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

  it("marks an opaque, untextured page, and only that", () => {
    const root = document.documentElement;
    const { cssVars } = DRACULA_THEME;
    if (!cssVars) throw new Error("Dracula carries its tokens as data");
    const theme = (background: string, chrome = chromeOf(DRACULA_THEME)) => {
      const id = "user:ground" as const;
      setUserThemes([
        {
          ...DRACULA_THEME,
          id,
          chrome,
          cssVars: { ...cssVars, "--background": background },
        },
      ]);
      applyThemeToDocument(id);
      return root.hasAttribute("data-opaque-ground");
    };
    try {
      expect(theme("#111419")).toBe(true);
      expect(theme("oklch(0.18 0.022 262 / 0.55)")).toBe(false);
      // Texture behind an opaque page: the mask stays, whatever shows.
      expect(theme("#111419", chromeOf(FROST_DARK_THEME))).toBe(false);
      expect(theme("#111419")).toBe(true);
    } finally {
      setUserThemes([]);
      root.removeAttribute("data-opaque-ground");
    }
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
