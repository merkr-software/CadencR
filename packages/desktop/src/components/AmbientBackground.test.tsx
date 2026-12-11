// @vitest-environment jsdom
// Pinned to jsdom: asserts computed colors, which happy-dom does not normalize to rgb().
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CADENCR_THEME_LOGOS } from "@/lib/themes/logos";
import { NO_TEXTURE, type ThemeTexture } from "@/lib/themes/chrome";
import type { ThemeDefinition } from "@/lib/themes";
import { AmbientBackground } from "./AmbientBackground";

const PAUSED_ATTR = "data-ambient-paused";

let texture: ThemeTexture = NO_TEXTURE;
let assets: Record<string, string> = {};

vi.mock("@/hooks/useTheme", () => ({
  useTheme: (): { theme: ThemeDefinition } => ({
    theme: {
      id: "user:mine",
      label: "Mine",
      appearance: "dark",
      logo: CADENCR_THEME_LOGOS.dark,
      chrome: { chassis: "flat", tabs: "underline", texture },
      assets,
      swatch: {
        background: "#000",
        foreground: "#fff",
        primary: "#f0f",
        accent: "#0ff",
      },
      xterm: {} as ThemeDefinition["xterm"],
    },
  }),
}));

const HALO = {
  color: "#5fb3e0",
  size: 72,
  x: 28,
  y: 32,
  blur: 80,
  opacity: 0.5,
  drift: 28,
};

let focused = true;

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: hidden,
  });
}

function isPaused(): boolean {
  return document.documentElement.hasAttribute(PAUSED_ATTR);
}

describe("AmbientBackground", () => {
  beforeEach(() => {
    focused = true;
    setHidden(false);
    texture = { ...NO_TEXTURE, halos: [HALO] };
    assets = {};
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    // The lava simulation drives frames; keep them manual so no real frame
    // runs during a style assertion.
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute(PAUSED_ATTR);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("what the theme asked for", () => {
    it("renders nothing at all for a theme with no texture", () => {
      texture = NO_TEXTURE;
      const { container } = render(<AmbientBackground />);

      expect(container).toBeEmptyDOMElement();
      // Not even the visibility listener: a theme with no texture has no
      // animation to pause, so it must cost nothing.
      expect(isPaused()).toBe(false);
      focused = false;
      window.dispatchEvent(new Event("blur"));
      expect(isPaused()).toBe(false);
    });

    it("renders one halo per declared halo, positioned by its centre", () => {
      texture = { ...NO_TEXTURE, halos: [HALO, { ...HALO, x: 79, size: 66 }] };
      const { container } = render(<AmbientBackground />);

      const halos = container.querySelectorAll<HTMLElement>(".halo");
      expect(halos).toHaveLength(2);
      expect(halos[0].style.left).toBe("28%");
      expect(halos[0].style.width).toBe("72vw");
      // Pulled back by half its size on each axis, because `transform` belongs
      // to the drift animation.
      expect(halos[0].style.marginLeft).toBe("-36vw");
      expect(halos[1].style.left).toBe("79%");
      expect(halos[1].style.marginLeft).toBe("-33vw");
    });

    it("keeps legacy drift local when the texture omits motion", () => {
      const { drift: _drift, ...haloWithoutDrift } = HALO;
      texture = {
        ...NO_TEXTURE,
        halos: [HALO, { ...HALO, drift: 42 }, HALO, HALO, { ...HALO, drift: 0 }, haloWithoutDrift],
      };
      const { container } = render(<AmbientBackground />);

      expect(container.querySelector(".ambient-orbit")).toBeNull();
      expect(container.querySelector(".ambient")).not.toHaveAttribute("data-orbit");
      const halos = Array.from(container.querySelectorAll<HTMLElement>(".ambient > .halo"));
      expect(halos.map((halo) => halo.style.animationDuration)).toEqual([
        "28s",
        "42s",
        "28s",
        "28s",
        "",
        "",
      ]);
      expect(halos.map((halo) => halo.style.animationName)).toEqual([
        "cadencr-drift-1",
        "cadencr-drift-2",
        "cadencr-drift-3",
        "cadencr-drift-1",
        "",
        "",
      ]);
    });

    it.each([
      {
        motion: undefined,
        names: ["cadencr-drift-1", "cadencr-drift-2", "cadencr-drift-3"],
      },
      { motion: "still", names: ["", "", ""] },
      {
        motion: "circular",
        names: ["cadencr-drift-1", "cadencr-drift-2", "cadencr-drift-3"],
      },
      { motion: "lava", names: ["", "", ""] },
      {
        motion: "glow",
        names: ["cadencr-glow", "cadencr-glow", "cadencr-glow"],
      },
    ] as const)("applies the texture's $motion and duration to all halos", ({ motion, names }) => {
      const { drift: legacyDuration, ...haloWithoutDrift } = HALO;
      texture = {
        ...NO_TEXTURE,
        motion,
        drift: 8,
        halos: [{ ...HALO, drift: legacyDuration }, { ...HALO, drift: 0 }, haloWithoutDrift],
      };
      const { container } = render(<AmbientBackground />);

      const styles = Array.from(
        container.querySelectorAll<HTMLElement>(".halo"),
        (halo) => halo.style,
      );
      expect(styles.map((style) => style.animationName)).toEqual(names);
      // Under `lava` the simulation owns `transform`, so the halos carry no
      // keyframe at all; every CSS motion runs all halos at the shared duration.
      expect(styles.map((style) => style.animationDuration)).toEqual(
        motion === "still" || motion === "lava" ? ["", "", ""] : ["8s", "8s", "8s"],
      );
      expect(container.querySelectorAll(".ambient-orbit")).toHaveLength(
        motion === "circular" ? 1 : 0,
      );
    });

    it("orbits the whole field around the viewport centre in circular mode", () => {
      texture = {
        ...NO_TEXTURE,
        motion: "circular",
        drift: 8,
        halos: [HALO, HALO],
      };
      const { container } = render(<AmbientBackground />);

      const ambient = container.querySelector<HTMLElement>(".ambient");
      expect(ambient?.hasAttribute("data-orbit")).toBe(true);
      // The rotation lives on its own layer, so a stationary halo can stay out
      // of it.
      const orbit = container.querySelector<HTMLElement>(".ambient-orbit");
      expect(orbit?.style.animationName).toBe("cadencr-orbit");
      expect(orbit?.style.animationDuration).toBe("8s");
      // The halos keep their own drift paths on top of the shared rotation.
      const halos = Array.from(container.querySelectorAll<HTMLElement>(".halo"));
      expect(halos.map((halo) => halo.style.animationName)).toEqual([
        "cadencr-drift-1",
        "cadencr-drift-2",
      ]);
    });

    it("uses the slowest legacy halo duration when circular motion is explicit", () => {
      texture = {
        ...NO_TEXTURE,
        motion: "circular",
        drift: null,
        halos: [
          { ...HALO, drift: 28 },
          { ...HALO, drift: 42 },
          { ...HALO, drift: 0 },
        ],
      };
      const { container } = render(<AmbientBackground />);

      const orbit = container.querySelector<HTMLElement>(".ambient-orbit");
      expect(orbit?.style.animationName).toBe("cadencr-orbit");
      expect(orbit?.style.animationDuration).toBe("42s");
      // The legacy halo with no duration has no motion of its own, so it stays
      // outside the rotating layer and keeps its authored position.
      const fixed = Array.from(container.querySelectorAll<HTMLElement>(".ambient > .halo"));
      expect(fixed).toHaveLength(1);
      expect(fixed[0].style.animationName).toBe("");
      expect(orbit?.querySelectorAll(".halo")).toHaveLength(2);
    });

    it("preserves paint order when fixed halos split the orbit into multiple layers", () => {
      const { drift: _drift, ...haloWithoutDrift } = HALO;
      texture = {
        ...NO_TEXTURE,
        motion: "circular",
        halos: [
          HALO,
          { ...HALO, x: 29, drift: 0 },
          { ...HALO, x: 30, drift: 42 },
          { ...haloWithoutDrift, x: 31 },
        ],
      };
      const { container } = render(<AmbientBackground />);

      const halos = Array.from(container.querySelectorAll<HTMLElement>(".halo"));
      expect(halos.map((halo) => halo.style.left)).toEqual(["28%", "29%", "30%", "31%"]);
      expect(
        halos.map((halo) => halo.closest<HTMLElement>(".ambient-orbit")?.style.animationDuration),
      ).toEqual(["42s", undefined, "42s", undefined]);
      expect(container.querySelectorAll(".ambient-orbit")).toHaveLength(2);
    });

    it("restarts all orbit groups together when a legacy halo stops moving", () => {
      texture = {
        ...NO_TEXTURE,
        motion: "circular",
        halos: [HALO, { ...HALO, x: 40 }, { ...HALO, x: 60, drift: 42 }],
      };
      const { container, rerender } = render(<AmbientBackground />);
      const originalOrbit = container.querySelector(".ambient-orbit");
      expect(originalOrbit?.querySelectorAll(".halo")).toHaveLength(3);

      const [first, middle, last] = texture.halos;
      texture = { ...texture, halos: [first, { ...middle, drift: 0 }, last] };
      rerender(<AmbientBackground />);

      // Reusing the first wrapper would keep its running CSS animation.
      expect(originalOrbit).not.toBeInTheDocument();
      expect(
        Array.from(
          container.querySelectorAll<HTMLElement>(".halo"),
          (halo) => halo.closest<HTMLElement>(".ambient-orbit")?.style.animationDuration,
        ),
      ).toEqual(["42s", undefined, "42s"]);
    });

    it("runs the lava simulation instead of a per-halo keyframe", () => {
      texture = {
        ...NO_TEXTURE,
        motion: "lava",
        drift: 8,
        halos: [HALO, HALO],
      };
      const { container } = render(<AmbientBackground />);

      const halos = Array.from(container.querySelectorAll<HTMLElement>(".halo"));
      expect(halos.map((halo) => halo.style.animationName)).toEqual(["", ""]);
      // The loop asked for a frame, and the orbit belongs to circular only.
      expect(window.requestAnimationFrame).toHaveBeenCalled();
      expect(container.querySelector(".ambient")?.hasAttribute("data-orbit")).toBe(false);
    });

    it("moves only legacy halos with a duration, until a positive shared duration overrides it", () => {
      const { drift: _drift, ...haloWithoutDrift } = HALO;
      texture = {
        ...NO_TEXTURE,
        motion: "lava",
        halos: [HALO, { ...HALO, drift: 0 }, haloWithoutDrift],
      };
      const request = vi.mocked(window.requestAnimationFrame);
      const { container, rerender } = render(<AmbientBackground />);
      const [moving, fixed, missing] = container.querySelectorAll<HTMLElement>(".halo");
      request.mock.lastCall?.[0](performance.now() + 100);

      expect(moving.style.transform).toMatch(/^translate3d\(/);
      expect(fixed.style.transform).toBe("");
      expect(missing.style.transform).toBe("");

      texture = { ...texture, drift: 8 };
      rerender(<AmbientBackground />);
      request.mock.lastCall?.[0](performance.now() + 200);

      expect(fixed.style.transform).toMatch(/^translate3d\(/);
      expect(missing.style.transform).toMatch(/^translate3d\(/);

      const transforms = [moving, fixed, missing].map((halo) => halo.style.transform);
      texture = { ...texture, drift: 0 };
      rerender(<AmbientBackground />);
      expect([moving, fixed, missing].map((halo) => halo.style.transform)).toEqual(transforms);
    });

    it("restores legacy-static lava halos when the shared duration is removed", () => {
      const { drift: _drift, ...haloWithoutDrift } = HALO;
      texture = {
        ...NO_TEXTURE,
        motion: "lava",
        drift: 8,
        halos: [
          { ...HALO, drift: 0 },
          { ...haloWithoutDrift, x: 60 },
        ],
      };
      const { container, rerender } = render(<AmbientBackground />);
      const [fixed, missing] = container.querySelectorAll<HTMLElement>(".halo");
      vi.mocked(window.requestAnimationFrame).mock.lastCall?.[0](performance.now() + 100);

      expect(fixed.style.transform).toMatch(/^translate3d\(/);
      expect(missing.style.transform).toMatch(/^translate3d\(/);

      texture = { ...texture, drift: null };
      rerender(<AmbientBackground />);

      expect(fixed.style.transform).toBe("");
      expect(missing.style.transform).toBe("");
    });

    it("stops every halo and the orbit at a global drift of zero, even with legacy durations", () => {
      texture = {
        ...NO_TEXTURE,
        motion: "circular",
        drift: 8,
        halos: [HALO, HALO],
      };
      const { container, rerender } = render(<AmbientBackground />);

      const halos = Array.from(container.querySelectorAll<HTMLElement>(".halo"));
      expect(halos.map((halo) => halo.style.animationDuration)).toEqual(["8s", "8s"]);
      expect(container.querySelector<HTMLElement>(".ambient-orbit")?.style.animationName).toBe(
        "cadencr-orbit",
      );

      texture = { ...texture, drift: 0 };
      rerender(<AmbientBackground />);
      // With no shared duration the field is flat again: no rotating layer.
      expect(container.querySelector(".ambient-orbit")).toBeNull();
      expect(
        Array.from(
          container.querySelectorAll<HTMLElement>(".halo"),
          (halo) => halo.style.animationName,
        ),
      ).toEqual(["", ""]);
      const ambient = container.querySelector<HTMLElement>(".ambient");
      expect(ambient?.hasAttribute("data-orbit")).toBe(false);
    });

    it("uses the texture intensity for pulsing and static halos", () => {
      texture = {
        ...NO_TEXTURE,
        motion: "glow",
        intensity: 2,
        halos: [
          { ...HALO, opacity: 0.4 },
          { ...HALO, opacity: 0.7, drift: 0 },
        ],
      };
      const { container, rerender } = render(<AmbientBackground />);
      const [pulsing, still] = container.querySelectorAll<HTMLElement>(".halo");

      expect(pulsing.style.getPropertyValue("--halo-base-opacity")).toBe("0.8");
      expect(still.style.opacity).toBe("1");

      texture = { ...texture, intensity: 0 };
      rerender(<AmbientBackground />);
      expect(pulsing.style.getPropertyValue("--halo-base-opacity")).toBe("0");
      expect(still.style.opacity).toBe("0");
    });

    it("paints grain in the theme's own color, masked by the noise", () => {
      texture = {
        ...NO_TEXTURE,
        grain: { color: "#9ea8c7", opacity: 0.36, blend: "screen", scale: 180 },
      };
      const { container } = render(<AmbientBackground />);

      const grain = container.querySelector<HTMLElement>(".grain");
      expect(grain?.style.backgroundColor).toBe("rgb(158, 168, 199)");
      expect(grain?.style.maskSize).toBe("180px");
      expect(grain?.style.mixBlendMode).toBe("screen");
    });

    it("omits the veil unless the theme asked for one", () => {
      const { container: without } = render(<AmbientBackground />);
      expect(without.querySelector(".ambient-veil")).toBeNull();

      cleanup();
      texture = { ...NO_TEXTURE, halos: [HALO], veil: true };
      const { container: with_ } = render(<AmbientBackground />);
      expect(with_.querySelector(".ambient-veil")).not.toBeNull();
    });
  });

  describe("image assets", () => {
    const image = {
      asset: "paper.png",
      opacity: 0.2,
      blend: "multiply" as const,
      fit: "tile" as const,
      scale: 320,
    };

    it("paints the data URL the backend read out of the theme's folder", () => {
      texture = { ...NO_TEXTURE, image };
      assets = { "paper.png": "data:image/png;base64,AAAA" };
      const { container } = render(<AmbientBackground />);

      const layer = container.querySelector<HTMLElement>(".texture-image");
      expect(layer?.style.backgroundImage).toBe('url("data:image/png;base64,AAAA")');
      expect(layer?.style.backgroundSize).toBe("320px");
      expect(layer?.style.backgroundRepeat).toBe("repeat");
    });

    it("scales rather than tiles when the theme says cover", () => {
      texture = { ...NO_TEXTURE, image: { ...image, fit: "cover" } };
      assets = { "paper.png": "data:image/png;base64,AAAA" };
      const { container } = render(<AmbientBackground />);

      const layer = container.querySelector<HTMLElement>(".texture-image");
      expect(layer?.style.backgroundSize).toBe("cover");
      expect(layer?.style.backgroundRepeat).toBe("no-repeat");
    });

    it("skips the layer when the file never arrived, rather than painting a broken url", () => {
      texture = { ...NO_TEXTURE, halos: [HALO], image };
      assets = {};
      const { container } = render(<AmbientBackground />);

      expect(container.querySelector(".texture-image")).toBeNull();
      expect(container.querySelector(".halo")).not.toBeNull();
    });
  });

  describe("drift gating", () => {
    it("does not pause the motion while the window is visible", () => {
      render(<AmbientBackground />);
      expect(isPaused()).toBe(false);
    });

    it("keeps running when the window loses focus", () => {
      render(<AmbientBackground />);

      focused = false;
      window.dispatchEvent(new Event("blur"));
      expect(isPaused()).toBe(false);

      focused = true;
      window.dispatchEvent(new Event("focus"));
      expect(isPaused()).toBe(false);
    });

    it("pauses when the window is hidden and resumes when it is shown again", () => {
      render(<AmbientBackground />);

      setHidden(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(isPaused()).toBe(true);

      setHidden(false);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(isPaused()).toBe(false);
    });

    it("clears the paused state and stops reacting after unmount", () => {
      const { unmount } = render(<AmbientBackground />);

      setHidden(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(isPaused()).toBe(true);

      unmount();
      expect(isPaused()).toBe(false);

      // Listeners are gone: further events must not re-add the attribute.
      setHidden(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(isPaused()).toBe(false);
    });
  });
});
