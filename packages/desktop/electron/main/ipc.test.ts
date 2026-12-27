import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clipboard,
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";

/** What `whenRuntimeReady` answers: a test holds it to see who waits. */
const runtimeGate = vi.hoisted(() => ({ ready: Promise.resolve() }));

vi.mock("./runtime-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runtime-config")>()),
  whenRuntimeReady: () => runtimeGate.ready,
}));

const electronState = vi.hoisted(() => ({
  isPackaged: false,
  logsPath: "",
  preferredLanguages: vi.fn(() => ["fr-CA", "en-US"]),
  readClipboardText: vi.fn(() => "terminal paste"),
  openExternal: vi.fn<(_url: string) => Promise<void>>(() => Promise.resolve()),
  openPath: vi.fn<(_path: string) => Promise<string>>(() => Promise.resolve("")),
}));

vi.mock("./app-paths", () => ({
  resolveRendererDiagnosticHistory: () =>
    path.join(electronState.logsPath, "renderer-diagnostics.json"),
}));

vi.mock("./renderer-window-security", () => ({
  rendererLoadTarget: () => ({ kind: "url", value: "http://127.0.0.1:1420/" }),
}));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return electronState.isPackaged;
    },
    getPath: vi.fn(() => electronState.logsPath),
    getPreferredSystemLanguages: electronState.preferredLanguages,
    getVersion: vi.fn(() => "0.6.1"),
  },
  dialog: { showOpenDialog: vi.fn() },
  clipboard: { readText: electronState.readClipboardText },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn() },
  shell: {
    openExternal: electronState.openExternal,
    openPath: electronState.openPath,
    showItemInFolder: vi.fn(),
  },
}));

import { uiI18n } from "../../src/shared/ui-i18n";
import frFR from "../../src/lib/i18n/catalogs/fr-FR.json";
import {
  assertTrustedSender,
  canonicalFilePath,
  clearRegisteredFilePaths,
  openExternal,
  openExternalLink,
  parseNotifyOptions,
  parseZoomFactor,
  readFileBase64,
  registerIpc,
  registerFilePaths,
} from "./ipc";

function trustedEvent(
  senderFrameUrl: string | null = "http://127.0.0.1:1420/",
): IpcMainInvokeEvent {
  return {
    sender: { id: 7 },
    senderFrame:
      senderFrameUrl === null ? null : { url: senderFrameUrl, processId: 1, routingId: 2 },
  } as unknown as IpcMainInvokeEvent;
}

function ipcEvent(senderId: number, senderFrameUrl: string | null): IpcMainInvokeEvent {
  return {
    sender: { id: senderId },
    senderFrame:
      senderFrameUrl === null ? null : { url: senderFrameUrl, processId: 1, routingId: 2 },
  } as unknown as IpcMainInvokeEvent;
}

function mainWindow(): BrowserWindow {
  return {
    webContents: {
      id: 7,
      mainFrame: { processId: 1, routingId: 2, url: "http://127.0.0.1:1420/" },
    },
  } as unknown as BrowserWindow;
}

function ipcHandler(channel: string): (event: IpcMainInvokeEvent, payload?: unknown) => unknown {
  const handlerCall = vi.mocked(ipcMain.handle).mock.calls.find(([registeredChannel]) => {
    return registeredChannel === channel;
  });
  expect(handlerCall).toBeDefined();
  return handlerCall?.[1] as (event: IpcMainInvokeEvent, payload?: unknown) => unknown;
}

function ipcListener(channel: string): (event: IpcMainEvent) => void {
  const listenerCall = vi
    .mocked(ipcMain.on)
    .mock.calls.find(([registeredChannel]) => registeredChannel === channel);
  expect(listenerCall).toBeDefined();
  return listenerCall?.[1] as (event: IpcMainEvent) => void;
}

/** What a synchronous listener answers the sender of `event`. */
function syncAnswer(channel: string, event: IpcMainInvokeEvent): unknown {
  const syncEvent = { ...event, returnValue: undefined } as unknown as IpcMainEvent;
  ipcListener(channel)(syncEvent);
  return syncEvent.returnValue;
}

describe("ipc validators", () => {
  beforeEach(() => {
    electronState.isPackaged = false;
    electronState.logsPath = "";
    electronState.readClipboardText.mockClear();
    electronState.openExternal.mockClear();
    electronState.openPath.mockClear();
    vi.mocked(ipcMain.handle).mockClear();
    vi.mocked(ipcMain.on).mockClear();
    clearRegisteredFilePaths();
    runtimeGate.ready = Promise.resolve();
  });

  it("answers the runtime config only once the first service is up", async () => {
    const runtime = Promise.withResolvers<void>();
    runtimeGate.ready = runtime.promise;
    registerIpc({ getMainWindow: mainWindow });
    let answered = false;
    const answer = Promise.resolve(ipcHandler("runtime-config")(trustedEvent())).then(() => {
      answered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answered).toBe(false);
    runtime.resolve();
    await answer;
    expect(answered).toBe(true);
  });

  it.each([false, true])(
    "exposes system locale preferences to the trusted renderer (packaged=%s)",
    async (packaged) => {
      electronState.isPackaged = packaged;
      electronState.preferredLanguages.mockClear();
      registerIpc({ getMainWindow: mainWindow });
      const config: unknown = await ipcHandler("runtime-config")(trustedEvent());
      expect(config).not.toHaveProperty("authToken");
      expect(config).toHaveProperty("preferredLanguages", ["fr-CA", "en-US"]);
      expect(electronState.preferredLanguages).toHaveBeenCalledOnce();
    },
  );

  describe("interface language", () => {
    afterEach(async () => {
      await uiI18n.changeLanguage("en-US");
    });

    it("changes language only for a trusted renderer and supported locale", async () => {
      registerIpc({ getMainWindow: mainWindow });
      const setLanguage = ipcHandler("app:set-interface-language");
      await expect(setLanguage(ipcEvent(8, "http://127.0.0.1:1420/"), "fr")).rejects.toThrow();
      await expect(setLanguage(trustedEvent(), "it-IT")).rejects.toThrow(
        "Unsupported interface language",
      );
      expect(uiI18n.language).toBe("en-US");

      await expect(setLanguage(trustedEvent(), "fr")).resolves.toBeUndefined();
      expect(uiI18n.language).toBe("fr-FR");
      await expect(setLanguage(trustedEvent(), "pt-PT")).resolves.toBeUndefined();
      expect(uiI18n.language).toBe("pt-PT");
      expect(uiI18n.resolvedLanguage).toBe("pt-BR");
    });
  });

  it("looks up the project icon dialog labels using the active native language", async () => {
    registerIpc({ getMainWindow: mainWindow });
    const pickImageFile = ipcHandler("dialog:pick-image-file");
    const setLanguage = ipcHandler("app:set-interface-language");
    vi.mocked(dialog.showOpenDialog)
      .mockResolvedValueOnce({
        canceled: false,
        filePaths: ["/project/icon.svg"],
      })
      .mockResolvedValueOnce({ canceled: true, filePaths: [] });
    try {
      await setLanguage(trustedEvent(), "fr");
      await expect(pickImageFile(trustedEvent())).resolves.toBe("/project/icon.svg");
      expect(dialog.showOpenDialog).toHaveBeenLastCalledWith({
        title: frFR.ui.project.iconField.chooseProjectIcon,
        properties: ["openFile"],
        filters: [
          {
            name: frFR.ui.project.iconField.images,
            extensions: expect.arrayContaining(["svg", "png"]),
          },
        ],
      });

      await setLanguage(trustedEvent(), "en");
      await expect(pickImageFile(trustedEvent())).resolves.toBeNull();
      expect(dialog.showOpenDialog).toHaveBeenLastCalledWith({
        title: "Choose a project icon",
        properties: ["openFile"],
        filters: [{ name: "Images", extensions: expect.arrayContaining(["svg", "png"]) }],
      });
    } finally {
      await uiI18n.changeLanguage("en-US");
    }
  });

  it("bounds zoom factors", () => {
    expect(parseZoomFactor(1.25)).toBe(1.25);
    expect(() => parseZoomFactor(0.49)).toThrow(/between 0.5 and 2/);
    expect(() => parseZoomFactor(Number.NaN)).toThrow(/numeric/);
  });

  describe("app zoom", () => {
    const platform = process.platform;
    afterEach(() => Object.defineProperty(process, "platform", { value: platform }));

    function zoomWindow() {
      const base = mainWindow();
      const setZoomFactor = vi.fn();
      const setWindowButtonPosition = vi.fn();
      const win = {
        ...base,
        setWindowButtonPosition,
        webContents: { ...base.webContents, on: vi.fn(), setZoomFactor },
      } as unknown as BrowserWindow;
      return { win, setZoomFactor, setWindowButtonPosition };
    }

    const currentZoom = (event: IpcMainInvokeEvent): unknown =>
      syncAnswer("webview:current-zoom", event);

    it("keeps the factor for the next document instead of zooming per URL", async () => {
      const { win, setZoomFactor } = zoomWindow();
      registerIpc({ getMainWindow: () => win });
      await ipcHandler("webview:set-zoom")(trustedEvent(), 1.25);

      // `webContents.setZoomFactor` keys the level by URL; the preload zooms the view.
      expect(setZoomFactor).not.toHaveBeenCalled();
      expect(currentZoom(trustedEvent())).toBe(1.25);
    });

    it("answers another sender with no factor rather than leaving it blocked", async () => {
      const { win } = zoomWindow();
      registerIpc({ getMainWindow: () => win });
      await ipcHandler("webview:set-zoom")(trustedEvent(), 1.25);

      expect(currentZoom(ipcEvent(8, "http://127.0.0.1:1420/"))).toBeNull();
      expect(currentZoom(trustedEvent("https://example.com/"))).toBeNull();
    });

    it("refuses an out-of-range factor and keeps the last one", async () => {
      const { win } = zoomWindow();
      registerIpc({ getMainWindow: () => win });
      await ipcHandler("webview:set-zoom")(trustedEvent(), 1.1);

      expect(() => ipcHandler("webview:set-zoom")(trustedEvent(), 3)).toThrow(/between 0.5 and 2/);
      expect(() => ipcHandler("webview:set-zoom")(ipcEvent(8, null), 1.5)).toThrow(/untrusted/);
      expect(currentZoom(trustedEvent())).toBe(1.1);
    });

    it("places the macOS window buttons for the incoming factor", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      const { win, setWindowButtonPosition } = zoomWindow();
      registerIpc({ getMainWindow: () => win });
      await ipcHandler("window:set-traffic-lights-center")(trustedEvent(), 24);
      await ipcHandler("webview:set-zoom")(trustedEvent(), 1.5);

      // A 24px band center at 150% is 36pt from the top; the 14pt buttons start 7pt above.
      expect(setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 12, y: 29 });
    });
  });

  it("validates notification options", () => {
    expect(
      parseNotifyOptions({
        title: "Done",
        body: "Agent complete",
        featureId: 1,
        projectId: 2,
        routeType: "session",
        mode: "native",
      }),
    ).toEqual({
      title: "Done",
      body: "Agent complete",
      featureId: 1,
      projectId: 2,
      routeType: "session",
      mode: "native",
    });
    expect(() => parseNotifyOptions({ routeType: "bad" })).toThrow(/route type/);
    expect(() =>
      parseNotifyOptions({
        title: "Done",
        body: "Agent complete",
        featureId: 1,
        projectId: 2,
        routeType: "session",
        mode: "bogus",
      }),
    ).toThrow(/notification mode/);
  });

  it("validates a notification for a conversation on another machine", () => {
    const machineId = "0b8f4a3e-6a3c-4a4e-9c55-1f0b7f7e2a10";
    const conversationUuid = "5d1c0b52-2f43-4a77-8b0a-9e0c3f6f1d22";
    expect(
      parseNotifyOptions({
        title: "Done",
        body: "Agent complete",
        machineId,
        conversationUuid,
        routeType: "machine",
        mode: "in_app",
        featureId: 7,
      }),
    ).toEqual({
      title: "Done",
      body: "Agent complete",
      machineId,
      conversationUuid,
      routeType: "machine",
      mode: "in_app",
    });
    expect(() =>
      parseNotifyOptions({
        title: "Done",
        body: "Agent complete",
        machineId: "../etc",
        conversationUuid,
        routeType: "machine",
        mode: "native",
      }),
    ).toThrow(/machineId/);
  });

  it("canonicalizes files and rejects traversal and directories", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-ipc-"));
    const file = path.join(dir, "image.png");
    await fs.writeFile(file, "hello", "utf8");

    await expect(canonicalFilePath(file)).resolves.toBe(await fs.realpath(file));
    await expect(canonicalFilePath(`${dir}/../${path.basename(dir)}/image.png`)).rejects.toThrow(
      /contains `\.\.`/,
    );
    await expect(canonicalFilePath(dir)).rejects.toThrow(/not a file/);
  });

  it("uses dropped-file handles once", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-handle-"));
    const file = path.join(dir, "image.png");
    await fs.writeFile(file, "hello", "utf8");

    const [registered] = await registerFilePaths([file]);

    await expect(readFileBase64(registered.handle)).resolves.toBe(
      Buffer.from("hello").toString("base64"),
    );
    await expect(readFileBase64(registered.handle)).rejects.toThrow(/expired/);
  });

  it("opens only approved external urls", async () => {
    await openExternal("https://example.com/path");
    await expect(openExternal("http://example.com")).rejects.toThrow(/https/);
    await expect(openExternal("https://user@example.com")).rejects.toThrow(/credentials/);
    await expect(openExternal("https://127.0.0.1:5004")).rejects.toThrow(/Loopback/);
    expect(electronState.openExternal).toHaveBeenCalledTimes(1);
  });

  it("opens safe clicked file:// links with the default app, rejecting non-files", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-link-"));
    const file = path.join(dir, "spec.html");
    await fs.writeFile(file, "<html></html>", "utf8");

    await openExternalLink(pathToFileURL(file).href);
    expect(electronState.openPath).toHaveBeenCalledWith(await fs.realpath(file));

    await expect(openExternalLink(pathToFileURL(dir).href)).rejects.toThrow(/not a file/);
    await expect(
      openExternalLink(pathToFileURL(path.join(dir, "missing.html")).href),
    ).rejects.toThrow();
    await expect(openExternalLink("javascript:alert(1)")).rejects.toThrow(/Only http/);
    // Guard must fire before any path conversion or filesystem access: a file
    // URL host maps to a UNC host on Windows and stat-ing it dials out.
    await expect(openExternalLink("file://intranet-host/share/spec.html")).rejects.toThrow(
      /remote host/,
    );
    expect(electronState.openPath).toHaveBeenCalledTimes(1);
    expect(electronState.openExternal).not.toHaveBeenCalled();
  });

  it("opens bare absolute paths like file:// links", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-link-"));
    const file = path.join(dir, "crm prototype é.html");
    await fs.writeFile(file, "<html></html>", "utf8");

    // Markdown hrefs arrive percent-encoded (`crm%20prototype%20%C3%A9.html`).
    await openExternalLink(pathToFileURL(file).pathname);
    expect(electronState.openPath).toHaveBeenCalledWith(await fs.realpath(file));

    const script = path.join(dir, "run.command");
    await fs.writeFile(script, "content", "utf8");
    await expect(openExternalLink(script)).rejects.toThrow(/cannot be opened from links/);
    await expect(openExternalLink("relative/spec.html")).rejects.toThrow(/Invalid URL/);
    await expect(openExternalLink("//intranet-host/share/spec.html")).rejects.toThrow(
      /remote host/,
    );
    expect(electronState.openPath).toHaveBeenCalledTimes(1);
  });

  it("rejects executable, shortcut, and unknown local file types", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-link-"));
    for (const name of ["run.command", "run.exe", "launch.desktop", "unknown.custom", "README"]) {
      const file = path.join(dir, name);
      await fs.writeFile(file, "content", "utf8");
      await expect(openExternalLink(pathToFileURL(file).href)).rejects.toThrow(
        /cannot be opened from links/,
      );
    }
    expect(electronState.openPath).not.toHaveBeenCalled();
  });

  it("surfaces shell.openPath failures for file:// links", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-link-"));
    const file = path.join(dir, "spec.html");
    await fs.writeFile(file, "<html></html>", "utf8");
    electronState.openPath.mockResolvedValueOnce("No app is associated with this file.");

    await expect(openExternalLink(pathToFileURL(file).href)).rejects.toThrow(/No app/);
  });

  it("rejects a missing sender frame even when the sender webContents matched", () => {
    expect(() => assertTrustedSender(trustedEvent(null), () => mainWindow())).toThrow(
      /untrusted renderer/,
    );
    expect(() => assertTrustedSender(ipcEvent(8, null), () => mainWindow())).toThrow(
      /untrusted window/,
    );
    expect(() =>
      assertTrustedSender(trustedEvent("https://evil.example"), () => mainWindow()),
    ).toThrow(/untrusted renderer/);
  });

  it("registers trusted renderer error reports to the app log directory", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cadencr-renderer-error-ipc-"));
    electronState.logsPath = dir;

    registerIpc({
      getMainWindow: () => mainWindow(),
    });

    ipcHandler("app:renderer-error")(trustedEvent(), {
      source: "error",
      message: "global crash",
      stack: "Error: global crash",
    });

    const log = await fs.readFile(path.join(dir, "renderer-errors.log"), "utf8");
    expect(log).toContain("message: global crash");
  });

  it("does not expose privileged clipboard reads to renderers", () => {
    registerIpc({
      getMainWindow: () => mainWindow(),
    });

    const handlerCall = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => {
      return channel === "clipboard:read-text";
    });
    expect(handlerCall).toBeUndefined();
    expect(clipboard.readText).not.toHaveBeenCalled();
  });

  it("registers trusted native context-menu suppression for renderer-owned menus", () => {
    registerIpc({
      getMainWindow: () => mainWindow(),
    });

    expect(syncAnswer("context-menu:suppress-next", trustedEvent())).toBe(true);
  });

  it("registers native window control handlers", () => {
    const minimize = vi.fn();
    const maximize = vi.fn();
    const unmaximize = vi.fn();
    const close = vi.fn();
    const win = {
      webContents: {
        id: 7,
        mainFrame: { processId: 1, routingId: 2, url: "http://127.0.0.1:1420/" },
      },
      minimize,
      maximize,
      unmaximize,
      close,
      isMaximized: vi.fn(() => false),
    } as unknown as BrowserWindow;

    registerIpc({
      getMainWindow: () => win,
    });

    ipcHandler("app:window-minimize")(trustedEvent());
    ipcHandler("app:window-toggle-maximize")(trustedEvent());
    ipcHandler("app:window-close")(trustedEvent());

    expect(minimize).toHaveBeenCalledTimes(1);
    expect(maximize).toHaveBeenCalledTimes(1);
    expect(unmaximize).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
