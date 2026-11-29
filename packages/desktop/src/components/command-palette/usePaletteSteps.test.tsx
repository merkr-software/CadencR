// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmbientBackground } from "@/components/AmbientBackground";
import { ThemeSync } from "@/components/theme/ThemeSync";
import {
  DEFAULT_HALO_OVERRIDE,
  THEME_FOLLOW_SYSTEM_SETTING_KEY,
  THEME_SETTING_KEY,
  type HaloOverride,
  type ThemeId,
} from "@/lib/themes";
import { usePaletteView } from "./usePaletteView";

vi.mock("@/api/generated", () => ({
  useGetProjectSettings: () => ({ data: [] }),
  useListBranches: () => ({ data: [] }),
}));

let savedTheme: ThemeId;
const setTheme = vi.fn();
const oneDarkHalos: HaloOverride = {
  ...DEFAULT_HALO_OVERRIDE,
  enabled: true,
  count: 2,
  grainOpacity: 0.36,
};

vi.mock("@/api/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/settings")>()),
  useGetWorkspaceSettings: () => ({
    data: [
      { key: THEME_SETTING_KEY, value: savedTheme },
      { key: THEME_FOLLOW_SYSTEM_SETTING_KEY, value: "false" },
    ],
  }),
}));

vi.mock("@/hooks/useSetting", () => ({
  useSettingWriter: () => ({ isSaving: false, setValue: setTheme }),
}));

vi.mock("@/hooks/useSystemAppearance", () => ({
  useSystemAppearance: () => ({ appearance: "dark", error: null }),
}));

vi.mock("@/hooks/useUserThemes", () => ({
  useUserThemeRegistry: () => undefined,
}));

vi.mock("@/hooks/useHaloOverride", () => ({
  useHaloOverrideValue: (themeId: ThemeId) =>
    themeId === "one-dark" ? oneDarkHalos : DEFAULT_HALO_OVERRIDE,
}));

vi.mock("./usePaletteData", () => {
  const sources = {
    conversations: [],
    conversationsLoading: false,
    conversationsError: null,
    projects: [],
    projectNames: new Map(),
    attention: new Map(),
    nextActions: [],
  };
  const usage = { frecency: {}, recordUse: vi.fn() };
  const results = { items: [], loading: false, error: null };
  return {
    usePaletteSources: () => sources,
    usePaletteFrecency: () => usage,
    usePaletteFiles: () => results,
    usePaletteMessages: () => results,
  };
});

vi.mock("./usePaletteCommands", () => {
  const commands = { all: [], suggestions: [] };
  return { usePaletteCommands: () => commands };
});

vi.mock("./usePaletteOperations", () => {
  const ops = {};
  return { usePaletteOperations: () => ops };
});

const paletteProps = {
  activeProjectId: null,
  activeFeatureId: null,
  finish: vi.fn(),
  backRef: { current: null },
};

function Palette() {
  const { flow, selectedKey } = usePaletteView(paletteProps);
  return (
    <>
      <button onClick={() => flow.push({ kind: "step", step: { kind: "theme" } })}>
        Change theme
      </button>
      <input
        aria-label="Theme search"
        value={flow.text}
        onChange={(e) => flow.setText(e.target.value)}
      />
      <output aria-label="Selection">{selectedKey}</output>
      <button onClick={flow.back}>Back</button>
    </>
  );
}

function Preview({ showPalette = true }: { showPalette?: boolean }) {
  return (
    <>
      <ThemeSync />
      <AmbientBackground />
      {showPalette && <Palette />}
    </>
  );
}

describe("command palette theme preview", () => {
  const root = document.documentElement;

  beforeEach(() => {
    savedTheme = "cadencr-dark";
    setTheme.mockClear();
  });
  afterEach(cleanup);

  it("paints a highlighted theme with its own saved halos and exits without saving", () => {
    const { container, getByRole } = render(<Preview />);
    fireEvent.click(getByRole("button", { name: "Change theme" }));
    const search = getByRole("textbox", { name: "Theme search" });
    fireEvent.change(search, { target: { value: "Frost Dark" } });
    expect(getByRole("status", { name: "Selection" }).textContent).toBe("cmd:theme-frost-dark");
    expect(root.dataset.theme).toBe("frost-dark");
    expect(root.hasAttribute("data-halo-fallback")).toBe(false);
    expect(container.querySelectorAll(".halo").length).toBeGreaterThan(0);

    fireEvent.change(search, { target: { value: "One Dark" } });
    expect(getByRole("status", { name: "Selection" }).textContent).toBe("cmd:theme-one-dark");
    expect(root.dataset.theme).toBe("one-dark");
    expect(root.hasAttribute("data-halo-fallback")).toBe(true);
    expect(root.dataset.textureBase).toBe("on");
    expect(root.style.getPropertyValue("--ambient-base")).not.toBe("");
    expect(root.style.getPropertyValue("--ambient-veil-opacity")).toBe("0.55");
    expect(container.querySelectorAll(".halo")).toHaveLength(2);
    expect(container.querySelector<HTMLElement>(".grain")?.style.opacity).toBe("0.36");

    fireEvent.click(getByRole("button", { name: "Back" }));
    expect(root.dataset.theme).toBe("cadencr-dark");
    expect(root.hasAttribute("data-halo-fallback")).toBe(false);
    expect(container.querySelectorAll(".halo")).toHaveLength(0);
    expect(localStorage.getItem("cadencr.theme")).toBe("cadencr-dark");
    expect(setTheme).not.toHaveBeenCalled();
  });

  it("restores the same material when the palette unmounts", () => {
    savedTheme = "one-dark";
    const { container, getByRole, rerender } = render(<Preview />);
    fireEvent.click(getByRole("button", { name: "Change theme" }));
    fireEvent.change(getByRole("textbox", { name: "Theme search" }), {
      target: { value: "Frost Dark" },
    });
    expect(root.dataset.theme).toBe("frost-dark");

    rerender(<Preview showPalette={false} />);
    expect(root.dataset.theme).toBe("one-dark");
    expect(root.dataset.textureBase).toBe("on");
    expect(root.hasAttribute("data-halo-fallback")).toBe(true);
    expect(container.querySelectorAll(".halo")).toHaveLength(2);
  });
});
