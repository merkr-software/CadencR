import { describe, expect, it } from "vitest";
import { drawSnowScene } from "./snow-render";
import { SnowSimulation } from "./snow-simulation";
import type { SnowFlake } from "./snow-types";

interface Recording {
  ctx: CanvasRenderingContext2D;
  xs: number[];
  fills: number;
  strokes: number;
  arcs: number;
  fillAlphas: number[];
}

function recordingContext(): Recording {
  const rec: Recording = {
    ctx: null as unknown as CanvasRenderingContext2D,
    xs: [],
    fills: 0,
    strokes: 0,
    arcs: 0,
    fillAlphas: [],
  };
  const state = { globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 0 };
  const api = {
    clearRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: (x: number) => rec.xs.push(x),
    lineTo: (x: number) => rec.xs.push(x),
    quadraticCurveTo: (cx: number, _cy: number, x: number) => rec.xs.push(cx, x),
    arc: (x: number) => {
      rec.xs.push(x);
      rec.arcs += 1;
    },
    fill: () => {
      rec.fills += 1;
      rec.fillAlphas.push(state.globalAlpha);
    },
    stroke: () => {
      rec.strokes += 1;
    },
  };
  rec.ctx = Object.assign(state, api) as unknown as CanvasRenderingContext2D;
  return rec;
}

function makeFlake(overrides: Partial<SnowFlake>): SnowFlake {
  return {
    kind: "flake",
    x: 50,
    y: 50,
    vx: 0,
    vy: 0,
    radius: 2,
    fallSpeed: 80,
    swayPhase: 0,
    swaySpeed: 1,
    swayAmp: 0,
    alpha: 1,
    stick: 0.5,
    passedY: Number.NEGATIVE_INFINITY,
    life: Number.POSITIVE_INFINITY,
    swirl: 0,
    ...overrides,
  };
}

function fakeSim(flakes: SnowFlake[]): SnowSimulation {
  return { getMounds: () => [], getFlakes: () => flakes } as unknown as SnowSimulation;
}

function simWithBox(width = 300): SnowSimulation {
  const sim = new SnowSimulation({ width: 600, height: 600, random: () => 0.5 });
  sim.setSurfaces([{ id: "box", x: 100, y: 300, width }]);
  return sim;
}

describe("drawSnowScene — drifts", () => {
  it("draws nothing for a box that has no snow", () => {
    const rec = recordingContext();
    drawSnowScene(rec.ctx, simWithBox(), 600, 600);
    expect(rec.fills).toBe(0);
    expect(rec.strokes).toBe(0);
  });

  it("draws a single bump only around the bump, never along the whole box", () => {
    const sim = simWithBox(300);
    const box = sim.getMounds().find((m) => m.rect.id === "box")!;
    box.heights[20] = 3;
    const rec = recordingContext();
    drawSnowScene(rec.ctx, sim, 600, 600);
    const span = Math.max(...rec.xs) - Math.min(...rec.xs);
    expect(rec.fills).toBeGreaterThan(0);
    // One column plus its two feet — nowhere near the 300px box.
    expect(span).toBeLessThan(20);
  });

  it("draws separate drifts for separate stretches of snow", () => {
    const sim = simWithBox(300);
    const box = sim.getMounds().find((m) => m.rect.id === "box")!;
    box.heights[5] = 3;
    box.heights[6] = 2;
    box.heights[40] = 4;
    const rec = recordingContext();
    drawSnowScene(rec.ctx, sim, 600, 600);
    // Each drift gets one sheen stroke.
    expect(rec.strokes).toBe(2);
  });

  it("ignores columns with only a trace of snow", () => {
    const sim = simWithBox(300);
    const box = sim.getMounds().find((m) => m.rect.id === "box")!;
    box.heights.fill(0.2);
    const rec = recordingContext();
    drawSnowScene(rec.ctx, sim, 600, 600);
    expect(rec.fills).toBe(0);
  });
});

describe("drawSnowScene — particles", () => {
  it("draws a flake as one disc", () => {
    const rec = recordingContext();
    drawSnowScene(rec.ctx, fakeSim([makeFlake({})]), 600, 600);
    expect(rec.arcs).toBe(1);
  });

  it("draws a clump as a lumpy ball of several blobs", () => {
    const rec = recordingContext();
    drawSnowScene(rec.ctx, fakeSim([makeFlake({ kind: "clump", radius: 5 })]), 600, 600);
    expect(rec.arcs).toBe(3);
    expect(rec.fills).toBe(1);
  });

  it("fades powder out over the end of its life", () => {
    const rec = recordingContext();
    const fresh = makeFlake({ kind: "powder", life: 0.9, alpha: 0.8 });
    const dying = makeFlake({ kind: "powder", life: 0.1, alpha: 0.8 });
    drawSnowScene(rec.ctx, fakeSim([fresh, dying]), 600, 600);
    expect(rec.fillAlphas[0]).toBeCloseTo(0.8);
    expect(rec.fillAlphas[1]).toBeLessThan(0.4);
  });
});
