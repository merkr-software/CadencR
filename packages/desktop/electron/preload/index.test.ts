import { beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn<(key: string, api: Record<string, unknown>) => void>(),
  sendSync: vi.fn<(channel: string) => unknown>(() => 1.3),
  invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(() => Promise.resolve()),
  setZoomFactor: vi.fn<(factor: number) => void>(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: {
    sendSync: electron.sendSync,
    invoke: electron.invoke,
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn(),
  },
  webFrame: { setZoomFactor: electron.setZoomFactor, getZoomFactor: () => 1 },
  webUtils: { getPathForFile: vi.fn() },
}));
vi.mock("./cli-host-bridge", () => ({ cliHostBridge: () => ({}) }));
vi.mock("./notch-host-bridge", () => ({ notchHostBridge: () => ({}) }));
vi.mock("./plugin-tabs-host-bridge", () => ({
  installPluginTabPortRelay: vi.fn(),
  pluginTabsHostBridge: () => ({}),
}));

describe("main window preload", () => {
  // Each test evaluates the preload anew: Vitest clears mock calls between tests.
  beforeEach(() => {
    vi.resetModules();
  });

  it("opens the document at main's zoom before the page can run", async () => {
    await import("./index");

    expect(electron.sendSync).toHaveBeenCalledWith("webview:current-zoom");
    expect(electron.setZoomFactor).toHaveBeenCalledWith(1.3);
    const [zoomedAt] = electron.setZoomFactor.mock.invocationCallOrder;
    const [exposedAt] = electron.exposeInMainWorld.mock.invocationCallOrder;
    expect(zoomedAt).toBeLessThan(exposedAt ?? 0);
  });

  it("exposes a zoom setter that applies only what main accepted", async () => {
    await import("./index");
    const bridge = electron.exposeInMainWorld.mock.calls[0]?.[1];
    const setZoom = bridge?.setZoom as (factor: number) => Promise<void>;

    await setZoom(1.2);

    expect(electron.invoke).toHaveBeenCalledWith("webview:set-zoom", 1.2);
    expect(electron.setZoomFactor).toHaveBeenLastCalledWith(1.2);
  });
});
