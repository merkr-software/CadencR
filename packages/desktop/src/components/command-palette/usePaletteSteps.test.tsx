// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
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
import { usePaletteSteps, type PaletteStepsInput } from "./usePaletteSteps";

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

const input: PaletteStepsInput = {
  step: { kind: "theme" },
  text: "",
  selectedKey: "cmd:theme-frost-dark",
  projects: [],
  conversations: [],
  activeProjectId: null,
  ops: {
    openConversation: vi.fn(),
    createConversation: vi.fn(),
    addProject: vi.fn(),
    installCli: vi.fn(),
    setPinned: vi.fn(),
    restore: vi.fn(),
    openFile: vi.fn(),
    openMessage: vi.fn(),
  },
  context: {
    now: 0,
    activeProjectId: null,
    activeFeatureId: null,
    scope: "all",
    frecency: {},
    attention: new Map(),
    projectNames: new Map(),
  },
};

function Palette({ input }: { input: PaletteStepsInput }) {
  usePaletteSteps(input);
  return null;
}

function Preview({ palette }: { palette?: PaletteStepsInput }) {
  return (
    <>
      <ThemeSync />
      <AmbientBackground />
      {palette && <Palette input={palette} />}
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
    const { container, rerender } = render(<Preview palette={input} />);
    expect(root.dataset.theme).toBe("frost-dark");
    expect(root.hasAttribute("data-halo-fallback")).toBe(false);
    expect(container.querySelectorAll(".halo").length).toBeGreaterThan(0);

    rerender(<Preview palette={{ ...input, selectedKey: "cmd:theme-one-dark" }} />);
    expect(root.dataset.theme).toBe("one-dark");
    expect(root.hasAttribute("data-halo-fallback")).toBe(true);
    expect(root.dataset.textureBase).toBe("on");
    expect(root.style.getPropertyValue("--ambient-base")).not.toBe("");
    expect(root.style.getPropertyValue("--ambient-veil-opacity")).toBe("0.55");
    expect(container.querySelectorAll(".halo")).toHaveLength(2);
    expect(container.querySelector<HTMLElement>(".grain")?.style.opacity).toBe("0.36");

    rerender(<Preview palette={{ ...input, step: null }} />);
    expect(root.dataset.theme).toBe("cadencr-dark");
    expect(root.hasAttribute("data-halo-fallback")).toBe(false);
    expect(container.querySelectorAll(".halo")).toHaveLength(0);
    expect(localStorage.getItem("cadencr.theme")).toBe("cadencr-dark");
    expect(setTheme).not.toHaveBeenCalled();
  });

  it("restores the same material when the palette unmounts", () => {
    savedTheme = "one-dark";
    const { container, rerender } = render(<Preview palette={input} />);
    expect(root.dataset.theme).toBe("frost-dark");

    rerender(<Preview />);
    expect(root.dataset.theme).toBe("one-dark");
    expect(root.dataset.textureBase).toBe("on");
    expect(root.hasAttribute("data-halo-fallback")).toBe(true);
    expect(container.querySelectorAll(".halo")).toHaveLength(2);
  });
});
