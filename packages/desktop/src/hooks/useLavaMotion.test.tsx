// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThemeHalo } from "@/lib/themes/chrome";
import { useLavaMotion } from "./useLavaMotion";

const HALO: ThemeHalo = {
  color: "#5fb3e0",
  size: 72,
  x: 28,
  y: 32,
  blur: 80,
  opacity: 0.5,
  drift: 28,
};

/** The frame the hook asked for, so the test can drive the clock itself. */
let pending: FrameRequestCallback | null = null;
let clock = 0;

function Harness({
  halos,
  traverseSeconds,
}: {
  halos: ThemeHalo[];
  traverseSeconds: number | null;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useLavaMotion(
    ref,
    halos.map((halo) => ({ halo, drift: traverseSeconds ?? 0 })),
    traverseSeconds,
  );
  return (
    <div ref={ref}>
      {halos.map((halo, index) => (
        <div
          key={index}
          className="halo"
          style={{
            left: `${halo.x}%`,
            top: `${halo.y}%`,
            marginLeft: `${-halo.size / 2}vw`,
            marginTop: `${-halo.size / 2}vw`,
          }}
        />
      ))}
    </div>
  );
}

/** Run one frame `ms` after the previous one. */
function frame(ms: number): void {
  clock += ms;
  const callback = pending;
  pending = null;
  callback?.(clock);
}

function transforms(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>(".halo")].map((h) => h.style.transform);
}

function displacement(transform: string): { x: number; y: number } {
  const match = /translate3d\(([-\d.e]+)px, ([-\d.e]+)px, 0\)/.exec(transform);
  return { x: Number(match?.[1] ?? 0), y: Number(match?.[2] ?? 0) };
}

function renderedCenter(container: HTMLElement): { x: number; y: number } {
  const halo = container.querySelector<HTMLElement>(".halo")!;
  const match = /translate3d\(([-\d.e]+)px, ([-\d.e]+)px, 0\)/.exec(halo.style.transform);
  return {
    x: (Number.parseFloat(halo.style.left) / 100) * window.innerWidth + Number(match?.[1] ?? 0),
    y: (Number.parseFloat(halo.style.top) / 100) * window.innerHeight + Number(match?.[2] ?? 0),
  };
}

describe("useLavaMotion", () => {
  beforeEach(() => {
    pending = null;
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      pending = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      pending = null;
    });
    document.documentElement.removeAttribute("data-ambient-paused");
    document.documentElement.removeAttribute("data-animations");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute("data-ambient-paused");
    document.documentElement.removeAttribute("data-animations");
  });

  it("does nothing at all when the field is not a lava lamp", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={null} />);

    expect(pending).toBeNull();
    expect(transforms(container)).toEqual([""]);
  });

  it("does nothing at a zero traverse, which holds the blobs still", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={0} />);

    expect(pending).toBeNull();
    expect(transforms(container)).toEqual([""]);
  });

  it("moves the halos once frames start arriving", () => {
    const { container } = render(<Harness halos={[HALO, HALO]} traverseSeconds={30} />);
    expect(pending).not.toBeNull();

    // The first frame only starts the clock: a frame that ran no simulation
    // step writes nothing.
    frame(0);
    expect(transforms(container)).toEqual(["", ""]);

    frame(500);
    const first = transforms(container);
    expect(first[0]).toMatch(/^translate3d\(/);

    frame(1000);
    expect(transforms(container)).not.toEqual(first);
  });

  it("starts moving from the authored center rather than adding its offset twice", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    const before = renderedCenter(container);

    frame(60);
    const after = renderedCenter(container);

    expect(Math.abs(after.x - before.x)).toBeLessThan(1);
    expect(after.y - before.y).toBeGreaterThan(0);
    expect(after.y - before.y).toBeLessThan(3);
  });

  it("keeps the authored anchor after the viewport is resized", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    frame(60);
    vi.stubGlobal("innerWidth", 1600);
    vi.stubGlobal("innerHeight", 1000);
    window.dispatchEvent(new Event("resize"));
    frame(60);

    const after = renderedCenter(container);
    expect(Math.abs(after.x - 1600 * 0.28)).toBeLessThan(1);
    expect(after.y - 1000 * 0.32).toBeGreaterThan(0);
    expect(after.y - 1000 * 0.32).toBeLessThan(5);
  });

  it("scales the running positions when the viewport changes instead of re-seeding", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    // Let the blob travel well away from its authored anchor.
    for (let step = 0; step < 400; step += 1) frame(50);
    expect(transforms(container)[0]).not.toBe("");

    vi.stubGlobal("innerWidth", 1600);
    vi.stubGlobal("innerHeight", 1000);
    window.dispatchEvent(new Event("resize"));
    frame(50);

    const after = displacement(transforms(container)[0]);
    // A re-seed would put the blob back on its anchor and leave a near-zero
    // displacement; scaling keeps the distance it had already travelled.
    expect(Math.hypot(after.x, after.y)).toBeGreaterThan(10);
  });

  it("writes nothing while the ambient layer is paused", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    document.documentElement.setAttribute("data-ambient-paused", "");

    frame(0);
    frame(500);

    expect(transforms(container)).toEqual([""]);
  });

  it("writes nothing under the global motion kill-switch", () => {
    const { container } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    document.documentElement.setAttribute("data-animations", "off");

    frame(0);
    frame(500);

    expect(transforms(container)).toEqual([""]);
  });

  it("hands the halos back to their theme positions on unmount", () => {
    const { container, unmount } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    frame(0);
    frame(500);
    expect(transforms(container)[0]).not.toBe("");

    unmount();
    expect(container.querySelector<HTMLElement>(".halo")?.style.transform ?? "").toBe("");
  });

  it("keeps the blobs where they are when the duration changes", () => {
    const { container, rerender } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    frame(0);
    frame(500);
    const before = transforms(container)[0];

    // A duration change must not re-seed: the value is edited mid-motion.
    rerender(<Harness halos={[HALO]} traverseSeconds={12} />);
    expect(transforms(container)[0]).toBe(before);
  });

  it("pauses at zero, resumes in place, and resets when leaving lava", () => {
    const { container, rerender } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    for (let step = 0; step < 50; step += 1) frame(50);
    const before = transforms(container)[0];
    expect(Math.abs(displacement(before).y)).toBeGreaterThan(10);

    rerender(<Harness halos={[HALO]} traverseSeconds={0} />);
    expect(pending).toBeNull();
    frame(5000);
    expect(transforms(container)[0]).toBe(before);

    rerender(<Harness halos={[HALO]} traverseSeconds={30} />);
    expect(transforms(container)[0]).toBe(before);
    frame(50);
    const after = transforms(container)[0];
    expect(after).not.toBe(before);
    expect(Math.abs(displacement(after).y - displacement(before).y)).toBeLessThan(3);

    rerender(<Harness halos={[HALO]} traverseSeconds={null} />);
    expect(pending).toBeNull();
    expect(transforms(container)[0]).toBe("");
  });

  it("re-seeds when the theme's composition changes", () => {
    const { container, rerender } = render(<Harness halos={[HALO]} traverseSeconds={30} />);
    frame(0);
    frame(500);
    const before = transforms(container)[0];

    rerender(<Harness halos={[{ ...HALO, x: 79, y: 61 }]} traverseSeconds={30} />);
    frame(0);
    frame(500);

    expect(transforms(container)[0]).not.toBe(before);
  });
});
