import { beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  sendSync: vi.fn<(channel: string) => unknown>(),
  invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(),
  setZoomFactor: vi.fn<(factor: number) => void>(),
}));

vi.mock("electron", () => ({
  ipcRenderer: { sendSync: electron.sendSync, invoke: electron.invoke },
  webFrame: { setZoomFactor: electron.setZoomFactor },
}));

import { applyDocumentAppZoom, setAppZoom } from "./app-zoom";

describe("preload app zoom", () => {
  beforeEach(() => {
    electron.sendSync.mockReset();
    electron.invoke.mockReset();
    electron.setZoomFactor.mockReset();
  });

  it("opens each document at the factor main keeps, as a zoom of the view", () => {
    electron.sendSync.mockReturnValue(1.3);
    applyDocumentAppZoom();
    expect(electron.sendSync).toHaveBeenCalledWith("webview:current-zoom");
    expect(electron.setZoomFactor).toHaveBeenCalledWith(1.3);
  });

  it.each([null, undefined, 0, "1.3"])(
    "opens at 100%% when main knows no factor (%j), hiding a level kept for the URL",
    (answer) => {
      electron.sendSync.mockReturnValue(answer);
      applyDocumentAppZoom();
      expect(electron.setZoomFactor).toHaveBeenCalledWith(1);
    },
  );

  it("applies a factor only once main has accepted it", async () => {
    let accept: (() => void) | undefined;
    electron.invoke.mockReturnValue(
      new Promise<void>((resolve) => {
        accept = resolve;
      }),
    );
    const applied = setAppZoom(1.2);
    expect(electron.invoke).toHaveBeenCalledWith("webview:set-zoom", 1.2);
    expect(electron.setZoomFactor).not.toHaveBeenCalled();
    accept?.();
    await applied;
    expect(electron.setZoomFactor).toHaveBeenCalledWith(1.2);
  });

  it("leaves the zoom alone when main rejects the factor", async () => {
    electron.invoke.mockRejectedValue(new Error("Zoom factor must be between 0.5 and 2."));
    await expect(setAppZoom(3)).rejects.toThrow(/between 0.5 and 2/);
    expect(electron.setZoomFactor).not.toHaveBeenCalled();
  });
});
