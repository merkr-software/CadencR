import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: unknown, ...args: unknown[]) => void;

const electron = vi.hoisted(() => ({
  sendSync: vi.fn<(channel: string) => unknown>(),
  listeners: new Map<string, Listener>(),
  setZoomFactor: vi.fn<(factor: number) => void>(),
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    sendSync: electron.sendSync,
    on: (channel: string, listener: Listener) => electron.listeners.set(channel, listener),
  },
  webFrame: {
    setZoomFactor: electron.setZoomFactor,
    insertCSS: vi.fn(() => "key"),
    removeInsertedCSS: vi.fn(),
  },
}));

async function load(zoom: unknown): Promise<void> {
  electron.sendSync.mockImplementation((channel) =>
    channel === "cadencr-tab:current-zoom" ? zoom : "",
  );
  await import("./plugin-tab");
}

describe("custom tab preload", () => {
  beforeEach(() => {
    vi.resetModules();
    electron.listeners.clear();
    electron.setZoomFactor.mockReset();
  });

  it("opens at the app zoom, then follows it", async () => {
    await load(1.3);
    expect(electron.setZoomFactor).toHaveBeenLastCalledWith(1.3);
    electron.listeners.get("cadencr-tab:zoom")?.({}, 0.9);
    expect(electron.setZoomFactor).toHaveBeenLastCalledWith(0.9);
  });

  it("opens at 100% when main knows no factor", async () => {
    await load(null);
    expect(electron.setZoomFactor).toHaveBeenLastCalledWith(1);
  });
});
