import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";

const electronState = vi.hoisted(() => ({
  isPackaged: true,
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
}));

const imageState = vi.hoisted(() => ({ fetchChangelogImage: vi.fn() }));

vi.mock("./changelog-images", () => ({ fetchChangelogImage: imageState.fetchChangelogImage }));

const updaterState = vi.hoisted(() => ({
  loads: 0,
  allowPrerelease: false,
  allowDowngrade: false,
  channel: null as string | null,
  quitAndInstall: vi.fn(),
  checkForUpdates: vi.fn(() => Promise.resolve()),
  on: vi.fn(),
}));

const installType = vi.hoisted(() => ({ value: "deb" }));
vi.mock("./linux-install-type", () => ({
  detectLinuxInstallType: vi.fn(() => installType.value),
}));

vi.mock("./renderer-window-security", () => ({
  rendererLoadTarget: () => ({ kind: "file", value: "/app/index.html" }),
}));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return electronState.isPackaged;
    },
    getVersion: () => "0.1.0",
  },
  ipcMain: {
    handle: vi.fn(
      (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
        electronState.handlers.set(channel, handler);
      },
    ),
  },
}));

vi.mock("electron-updater", () => {
  updaterState.loads += 1;
  return {
    default: {
      autoUpdater: {
        get allowPrerelease() {
          return updaterState.allowPrerelease;
        },
        set allowPrerelease(value: boolean) {
          updaterState.allowPrerelease = value;
        },
        get allowDowngrade() {
          return updaterState.allowDowngrade;
        },
        set allowDowngrade(value: boolean) {
          updaterState.allowDowngrade = value;
        },
        get channel() {
          return updaterState.channel;
        },
        set channel(value: string | null) {
          updaterState.channel = value;
          // Mirror electron-updater's real setter side effect so tests catch regressions.
          updaterState.allowDowngrade = true;
        },
        get autoDownload() {
          return true;
        },
        set autoDownload(_value: boolean) {},
        get autoInstallOnAppQuit() {
          return true;
        },
        set autoInstallOnAppQuit(_value: boolean) {},
        get logger() {
          return console;
        },
        set logger(_value: Console) {},
        checkForUpdates: updaterState.checkForUpdates,
        quitAndInstall: updaterState.quitAndInstall,
        on: updaterState.on,
      },
    },
  };
});

function trustedEvent(): IpcMainInvokeEvent {
  return {
    sender: { id: 7 },
    senderFrame: { url: "file:///app/index.html", processId: 1, routingId: 2 },
  } as unknown as IpcMainInvokeEvent;
}

function mainWindow(): BrowserWindow {
  return {
    isDestroyed: () => false,
    webContents: {
      id: 7,
      mainFrame: { url: "file:///app/index.html", processId: 1, routingId: 2 },
      isDestroyed: () => false,
      send: vi.fn(),
    },
  } as unknown as BrowserWindow;
}

describe("auto-updater IPC", () => {
  beforeEach(() => {
    vi.resetModules();
    electronState.isPackaged = true;
    electronState.handlers.clear();
    updaterState.allowPrerelease = false;
    updaterState.allowDowngrade = false;
    updaterState.channel = null;
    updaterState.loads = 0;
    updaterState.quitAndInstall.mockClear();
    updaterState.checkForUpdates.mockClear();
    updaterState.on.mockClear();
    imageState.fetchChangelogImage.mockReset();
  });

  it("loads electron-updater when the updater starts, not with the main process", async () => {
    const { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } =
      await import("./updater");
    registerAutoUpdaterIpc({ getMainWindow: mainWindow });
    expect(updaterState.loads).toBe(0);

    initAutoUpdater({ getMainWindow: mainWindow });
    await vi.dynamicImportSettled();
    expect(updaterState.loads).toBe(1);
    expect(updaterState.on).toHaveBeenCalledWith("update-downloaded", expect.any(Function));
    shutdownAutoUpdater();
  });

  it("starts no check when the app quits before electron-updater has loaded", async () => {
    vi.useFakeTimers();
    try {
      const { initAutoUpdater, shutdownAutoUpdater } = await import("./updater");
      initAutoUpdater({ getMainWindow: mainWindow });
      shutdownAutoUpdater();
      await vi.dynamicImportSettled();

      expect(updaterState.on).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the first check when the app quits before it runs", async () => {
    vi.useFakeTimers();
    try {
      const { initAutoUpdater, shutdownAutoUpdater } = await import("./updater");
      initAutoUpdater({ getMainWindow: mainWindow });
      await vi.dynamicImportSettled();
      expect(vi.getTimerCount()).toBe(2);

      shutdownAutoUpdater();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("attaches the update listeners before a check sent while electron-updater loads", async () => {
    const { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } =
      await import("./updater");
    registerAutoUpdaterIpc({ getMainWindow: mainWindow });
    initAutoUpdater({ getMainWindow: mainWindow });
    const check = electronState.handlers.get("app:check-for-updates");
    expect(check).toBeDefined();
    await check?.(trustedEvent());
    await vi.dynamicImportSettled();
    await vi.waitFor(() => expect(updaterState.checkForUpdates).toHaveBeenCalledTimes(1));

    const listenersAttached = updaterState.on.mock.invocationCallOrder[0];
    const checked = updaterState.checkForUpdates.mock.invocationCallOrder[0];
    expect(listenersAttached).toBeLessThan(checked);
    shutdownAutoUpdater();
  });

  it("configures the platform feed and listeners before a check sent prior to initAutoUpdater", async () => {
    const realPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "linux" });
    try {
      const { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } =
        await import("./updater");
      registerAutoUpdaterIpc({ getMainWindow: mainWindow });
      const check = electronState.handlers.get("app:check-for-updates");
      expect(check).toBeDefined();

      let channelAtCheck: string | null = null;
      let allowDowngradeAtCheck = true;
      updaterState.checkForUpdates.mockImplementationOnce(() => {
        channelAtCheck = updaterState.channel;
        allowDowngradeAtCheck = updaterState.allowDowngrade;
        return Promise.resolve();
      });

      await check?.(trustedEvent());
      await vi.dynamicImportSettled();
      await vi.waitFor(() => expect(updaterState.checkForUpdates).toHaveBeenCalledTimes(1));

      expect(channelAtCheck).toBe("linux-alpha");
      expect(allowDowngradeAtCheck).toBe(false);
      const listenersBeforeInit = updaterState.on.mock.calls.length;
      expect(listenersBeforeInit).toBeGreaterThan(0);
      expect(updaterState.on.mock.invocationCallOrder[0]).toBeLessThan(
        updaterState.checkForUpdates.mock.invocationCallOrder[0],
      );

      // Calling initAutoUpdater afterward must not attach duplicate listeners.
      initAutoUpdater({ getMainWindow: mainWindow });
      await vi.dynamicImportSettled();
      expect(updaterState.on.mock.calls.length).toBe(listenersBeforeInit);
      shutdownAutoUpdater();
    } finally {
      Object.defineProperty(process, "platform", { value: realPlatform });
    }
  });

  it("runs install preparation before quitAndInstall for a Linux deb package", async () => {
    const { registerAutoUpdaterIpc } = await import("./updater");
    const calls: string[] = [];

    registerAutoUpdaterIpc({
      getMainWindow: () => mainWindow(),
      prepareInstallUpdate: async () => {
        calls.push("prepare");
      },
    });

    updaterState.quitAndInstall.mockImplementation(() => calls.push("quitAndInstall"));

    const handler = electronState.handlers.get("app:install-update");
    expect(handler).toBeDefined();
    await handler?.(trustedEvent());

    const checkHandler = electronState.handlers.get("app:check-for-updates");
    expect(checkHandler).toBeDefined();
    await checkHandler?.(trustedEvent());

    expect(calls).toEqual(["prepare", "quitAndInstall"]);
    expect(updaterState.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(updaterState.checkForUpdates).toHaveBeenCalledOnce();
  });

  it("rejects malformed image arguments before fetching", async () => {
    const { registerAutoUpdaterIpc } = await import("./updater");
    registerAutoUpdaterIpc({ getMainWindow: mainWindow });
    const handler = electronState.handlers.get("app:fetch-changelog-image");
    expect(handler).toBeDefined();

    for (const source of [undefined, null, 42, {}, []]) {
      await expect(handler?.(trustedEvent(), source)).rejects.toThrow(
        "Image source must be a string.",
      );
    }
    expect(imageState.fetchChangelogImage).not.toHaveBeenCalled();
  });

  it("fetches a validated image source from a trusted sender", async () => {
    const { registerAutoUpdaterIpc } = await import("./updater");
    registerAutoUpdaterIpc({ getMainWindow: mainWindow });
    const source = "https://raw.githubusercontent.com/merkr-software/cadencr/v0.13.1/docs/shot.png";
    const response = { data: new Uint8Array([137, 80, 78, 71]), mimeType: "image/png" };
    imageState.fetchChangelogImage.mockResolvedValue(response);
    const handler = electronState.handlers.get("app:fetch-changelog-image");
    expect(handler).toBeDefined();

    await expect(handler?.(trustedEvent(), source)).resolves.toEqual(response);
    expect(imageState.fetchChangelogImage).toHaveBeenCalledWith(source);
  });

  it("keeps the wish to install once agents finish for a reloaded renderer", async () => {
    const { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } =
      await import("./updater");
    const window = mainWindow();
    registerAutoUpdaterIpc({ getMainWindow: () => window });
    initAutoUpdater({ getMainWindow: () => window });
    await vi.dynamicImportSettled();
    const setWish = electronState.handlers.get("app:set-install-when-agents-finish");
    const read = electronState.handlers.get("app:update-state");
    expect(setWish).toBeDefined();

    // Nothing downloaded yet: refused, not recorded.
    expect(() => setWish?.(trustedEvent(), true)).toThrow("No downloaded update");
    expect(() => setWish?.(trustedEvent(), "yes")).toThrow("must be a boolean");

    const downloaded = updaterState.on.mock.calls.find(
      ([event]) => event === "update-downloaded",
    )?.[1] as (info: { version: string }) => void;
    downloaded({ version: "0.2.0" });
    expect(await setWish?.(trustedEvent(), true)).toMatchObject({ installWhenAgentsFinish: true });
    expect(window.webContents.send).toHaveBeenLastCalledWith(
      "update:state",
      expect.objectContaining({ installWhenAgentsFinish: true }),
    );
    expect(await read?.(trustedEvent())).toMatchObject({ installWhenAgentsFinish: true });

    // Installing settles the wish.
    await electronState.handlers.get("app:install-update")?.(trustedEvent());
    expect(updaterState.quitAndInstall).toHaveBeenCalledOnce();
    expect(await read?.(trustedEvent())).toMatchObject({ installWhenAgentsFinish: false });
    shutdownAutoUpdater();
  });

  it("keeps the update state in the main process for a renderer that mounts later", async () => {
    const { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } =
      await import("./updater");
    const window = mainWindow();
    registerAutoUpdaterIpc({ getMainWindow: () => window });
    initAutoUpdater({ getMainWindow: () => window });
    await vi.dynamicImportSettled();
    const listener = (name: string) =>
      updaterState.on.mock.calls.find(([event]) => event === name)?.[1] as (info: {
        version: string;
      }) => void;
    listener("update-downloaded")({ version: "0.2.0" });

    // A reloaded renderer (or a new window) reads the current state on mount.
    const read = electronState.handlers.get("app:update-state");
    expect(read).toBeDefined();
    expect(await read?.(trustedEvent())).toMatchObject({
      status: "downloaded",
      version: "0.2.0",
      progress: 100,
    });
    shutdownAutoUpdater();
  });

  describe("an unofficial Linux install", () => {
    const realPlatform = process.platform;
    afterEach(() => {
      Object.defineProperty(process, "platform", { value: realPlatform });
      installType.value = "deb";
    });

    it("is unsupported from startup, for a check, and without a duplicate publish", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      installType.value = "unknown";
      const { initAutoUpdater, registerAutoUpdaterIpc } = await import("./updater");
      const window = mainWindow();
      registerAutoUpdaterIpc({ getMainWindow: () => window });
      initAutoUpdater({ getMainWindow: () => window });
      await vi.dynamicImportSettled();

      const read = await electronState.handlers.get("app:update-state")?.(trustedEvent());
      expect(read).toMatchObject({
        status: "unsupported",
        unsupportedReason: "unsupported-install",
        unsupportedMessage: null,
        revision: 1,
      });
      const checked = await electronState.handlers.get("app:check-for-updates")?.(trustedEvent());
      expect(checked).toEqual(read);
      expect(window.webContents.send).toHaveBeenCalledOnce();
      expect(updaterState.checkForUpdates).not.toHaveBeenCalled();
    });
  });

  it("publishes a stable development-build reason for an explicit update check", async () => {
    electronState.isPackaged = false;
    const { registerAutoUpdaterIpc } = await import("./updater");
    const window = mainWindow();
    registerAutoUpdaterIpc({ getMainWindow: () => window });

    const checked = await electronState.handlers.get("app:check-for-updates")?.(trustedEvent());
    expect(checked).toMatchObject({
      status: "unsupported",
      unsupportedReason: "dev-build",
      unsupportedMessage: null,
    });
    expect(updaterState.checkForUpdates).not.toHaveBeenCalled();
  });

  it("replays dev update events into the main-process state", async () => {
    electronState.isPackaged = false;
    vi.stubEnv(
      "CADENCR_DEV_UPDATE_EVENTS",
      JSON.stringify([
        { kind: "available", version: "9.9.9" },
        { kind: "download-progress", percent: 42, bytesPerSecond: 1 },
      ]),
    );
    try {
      const { initAutoUpdater, registerAutoUpdaterIpc } = await import("./updater");
      const window = mainWindow();
      registerAutoUpdaterIpc({ getMainWindow: () => window });
      initAutoUpdater({ getMainWindow: () => window });
      await vi.dynamicImportSettled();
      expect(await electronState.handlers.get("app:update-state")?.(trustedEvent())).toMatchObject({
        status: "downloading",
        version: "9.9.9",
        progress: 42,
      });
      expect(updaterState.on).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("surfaces malformed dev update events instead of ignoring them", async () => {
    electronState.isPackaged = false;
    vi.stubEnv("CADENCR_DEV_UPDATE_EVENTS", '[{"kind":"downloaded"}]');
    try {
      const { initAutoUpdater, registerAutoUpdaterIpc } = await import("./updater");
      registerAutoUpdaterIpc({ getMainWindow: mainWindow });
      initAutoUpdater({ getMainWindow: mainWindow });
      await vi.dynamicImportSettled();
      expect(await electronState.handlers.get("app:update-state")?.(trustedEvent())).toMatchObject({
        status: "error",
        error: expect.stringMatching(/^Invalid dev update events/),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe("Linux alpha prerelease channel", () => {
    const realPlatform = process.platform;

    afterEach(() => {
      Object.defineProperty(process, "platform", { value: realPlatform });
    });

    it("tracks linux-alpha on Linux without enabling downgrades", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const { initAutoUpdater, shutdownAutoUpdater } = await import("./updater");
      initAutoUpdater({ getMainWindow: mainWindow });
      await vi.dynamicImportSettled();
      expect(updaterState.allowPrerelease).toBe(true);
      expect(updaterState.channel).toBe("linux-alpha");
      expect(updaterState.allowDowngrade).toBe(false);
      shutdownAutoUpdater();
    });

    it("leaves macOS on the default stable release channel", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      const { initAutoUpdater, shutdownAutoUpdater } = await import("./updater");
      initAutoUpdater({ getMainWindow: mainWindow });
      await vi.dynamicImportSettled();
      expect(updaterState.allowPrerelease).toBe(false);
      expect(updaterState.channel).toBeNull();
      expect(updaterState.allowDowngrade).toBe(false);
      shutdownAutoUpdater();
    });
  });

  describe("a latest release without latest-linux.yml", () => {
    const realPlatform = process.platform;
    const missingFeed = Object.assign(new Error("Cannot find latest-linux.yml"), {
      code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    });
    const noPublishedVersions = Object.assign(new Error("No published versions on GitHub"), {
      code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS",
    });

    afterEach(() => {
      Object.defineProperty(process, "platform", { value: realPlatform });
    });

    async function checkWith(platform: NodeJS.Platform, error: Error) {
      Object.defineProperty(process, "platform", { value: platform });
      updaterState.checkForUpdates.mockImplementationOnce(() => Promise.reject(error));
      const { registerAutoUpdaterIpc } = await import("./updater");
      const window = mainWindow();
      registerAutoUpdaterIpc({ getMainWindow: () => window });
      const checking = await electronState.handlers.get("app:check-for-updates")?.(trustedEvent());
      expect(checking).toMatchObject({ status: "checking" });
      // The check publishes `checking`, then its outcome.
      await vi.waitFor(() => expect(window.webContents.send).toHaveBeenCalledTimes(2));
      const [channel, outcome] = vi.mocked(window.webContents.send).mock.calls[1];
      expect(channel).toBe("update:state");
      return outcome;
    }

    it("means no update yet on Linux, where the alpha ships on its own prerelease", async () => {
      expect(await checkWith("linux", missingFeed)).toMatchObject({
        status: "up-to-date",
        version: "0.1.0",
      });
    });

    it("treats an empty linux-alpha feed window as up to date on Linux", async () => {
      expect(await checkWith("linux", noPublishedVersions)).toMatchObject({
        status: "up-to-date",
        version: "0.1.0",
      });
    });

    it("treats an empty linux-alpha feed window as up to date on background Linux error events", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } =
        await import("./updater");
      const window = mainWindow();
      registerAutoUpdaterIpc({ getMainWindow: () => window });
      initAutoUpdater({ getMainWindow: () => window });
      await vi.dynamicImportSettled();
      const onError = updaterState.on.mock.calls.find(([event]) => event === "error")?.[1] as (
        error: Error,
      ) => void;
      onError(noPublishedVersions);
      expect(await electronState.handlers.get("app:update-state")?.(trustedEvent())).toMatchObject({
        status: "up-to-date",
        version: "0.1.0",
      });
      shutdownAutoUpdater();
    });

    it("keeps ERR_UPDATER_NO_PUBLISHED_VERSIONS as an error on macOS", async () => {
      expect(await checkWith("darwin", noPublishedVersions)).toMatchObject({
        status: "error",
        error: "No published versions on GitHub",
      });
    });

    it("stays an error on macOS, whose feed every release carries", async () => {
      expect(await checkWith("darwin", missingFeed)).toMatchObject({
        status: "error",
        error: "Cannot find latest-linux.yml",
      });
    });

    it("leaves other Linux update failures as errors", async () => {
      expect(await checkWith("linux", new Error("network down"))).toMatchObject({
        status: "error",
        error: "network down",
      });
    });
  });
});
