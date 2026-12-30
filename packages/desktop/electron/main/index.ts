import { translateUi as t } from "../../src/shared/ui-i18n";
import path from "node:path";
import { installMainTelemetry } from "./main-telemetry";
import { closeAllWindowsForQuit, reportShutdownFailure } from "./window-shutdown";
import { app, BrowserWindow, dialog, protocol } from "electron";
import { loadDevEnv } from "./env";
import { clearRegisteredFilePaths, registerIpc, registerThemeEvents } from "./ipc";
import { startApplicationMenu } from "./menu";
import { registerPower, shutdownPower } from "./power";
import { refreshBrowserOriginPolicy, setRuntimeConfig, setRuntimeReady } from "./runtime-config";
import { installServiceTransport } from "./service-transport";
import { registerMeshPeerPinsIpc } from "./mesh-peer-pins-ipc";
import { initAutoUpdater, registerAutoUpdaterIpc, shutdownAutoUpdater } from "./updater";
import {
  createDevSidecarHandle,
  productionDbPath,
  waitForDevSidecar,
  type SidecarHandle,
  type SidecarStatusUpdate,
} from "./sidecar";
import { createSplashWindow, initializeStartupLanguage } from "./splash";
import { installContextMenu } from "./context-menu";
import { resolveDevProfile, type DevProfile } from "./dev-user-data";
import { sendToWindow } from "./safe-send";
import {
  registerBrowserBridgeWithService,
  startAgentBrowserBridge,
} from "./service-browser-bridge";
import { registerAppLifecycleIpc } from "./app-lifecycle-ipc";
import { registerCliIpc, type CliController } from "./cli-ipc";
import { focusForCliRequest, registerSecondInstance } from "./second-instance";
import { createCloseCoordinator, windowCloseQuits } from "./close-coordinator";
import { VoluntaryQuit, waitForStartupBeforeQuit } from "./shutdown-intent";
import { createPackagedService } from "./packaged-service";
import { RendererHealth } from "./renderer-health";
import { registerBrowserIpc } from "./browser-ipc";
import type { BrowserBridgeHandle } from "./browser-bridge-server";
import type { BrowserManager } from "./browser-manager";
import { handleStartupRecoveryAction } from "./startup-recovery-actions";
import { buildStartupRecovery } from "./startup-recovery";
import { installDefaultRendererCrashRecovery } from "./renderer-crash-recovery";
import { configureLinuxOzonePlatform } from "./linux-ozone-platform";
import { installCsp, rendererLoadTarget, secureWebContents } from "./renderer-window-security";
import { registerNotchIpc } from "./notch-ipc";
import type { NotchController } from "./notch-window";
import { PLUGIN_TAB_PRIVILEGED_SCHEME } from "./plugin-tabs/plugin-tab-ids";
import { registerPluginTabIpc } from "./plugin-tabs/plugin-tab-ipc";
import type { PluginTabManager } from "./plugin-tabs/plugin-tab-manager";
import { readStoredAppZoom } from "./app-zoom";
import type { AppCloseAnswer, AppCloseRequest } from "../../src/shared/app-close";
import { createMainBrowserWindow, type MainWindow } from "./main-window";
import { createWindowStateNotices } from "./window-state";
import { WINDOW_STATE_NOTICE_CHANNEL } from "../../src/shared/window-state-notice";
import { createStartupReveal, splashDelayMs } from "./startup-reveal";
import { createStartupSplash } from "./startup-splash";
let mainWindow: BrowserWindow | null = null;
let sidecar: SidecarHandle | null = null;
let allowClose = false;
const voluntaryQuit = new VoluntaryQuit();
let preparingUpdate = false;
let runtimeStarting: Promise<void> | null = null;
let ipcRegistered = false;
let themeEventsRegistered = false;
let powerRegistered = false;
let updaterRegistered = false;
let sidecarStopPromise: Promise<void> | null = null;
let browserIpcRegistered = false;
let browserManager: BrowserManager | null = null;
let browserBridge: BrowserBridgeHandle | null = null;
let notch: NotchController | null = null;
let pluginTabs: PluginTabManager | null = null;
let shutdownReady = false;
/** Dev-env load result from module scope; the failure is re-raised by `bootstrap()`. */
let devProfile: DevProfile | null = null;
let cliController: CliController | null = null;
/** The `cadencr` command's requests; registered on first use (it may beat `ready`). */
const cli = (): CliController =>
  (cliController ??= registerCliIpc({ getMainWindow: () => mainWindow }));

function startupRecoveryDbPath(): string {
  if (app.isPackaged) return productionDbPath();
  return process.env.CADENCR_DB_PATH || productionDbPath();
}

/** The interface language main starts in; startup errors wait for it. */
let startupLanguage: Promise<void> = Promise.resolve();

async function prepareRuntime(): Promise<void> {
  const onStatus = (update: SidecarStatusUpdate): void => {
    startupSplash.setPhase(update.phase, update.detail);
  };
  if (app.isPackaged) {
    await adoptSidecar(await packagedService.spawn(onStatus));
    return;
  }
  const devSidecar = createDevSidecarHandle();
  await waitForDevSidecar(devSidecar, onStatus);
  if (browserBridge) await registerBrowserBridgeWithService(devSidecar, browserBridge);
  await adoptSidecar(devSidecar);
}

async function adoptSidecar(handle: SidecarHandle): Promise<void> {
  sidecar = handle;
  setRuntimeConfig({ baseUrl: handle.baseUrl, authToken: handle.authToken });
  await Promise.all([refreshBrowserOriginPolicy(), readStoredAppZoom()]);
  setRuntimeReady();
}

// The main window opens hidden and shows once its app has painted; the splash,
// built only for a slow or failed start, hands over to it then.
const startupSplash = createStartupSplash({
  open: () => createSplashWindow(app.getVersion()),
  quit: () => app.quit(),
  // A quit in progress may still be cancelled: the splash shows meanwhile, as
  // it would have been on screen already.
  mayOpen: () => !shutdownReady,
  runRecoveryAction: handleStartupRecoveryAction,
});
const startupReveal = createStartupReveal<MainWindow>({ onRevealed: startupSplash.close });
// The renderer drains them when it mounts, and again when told.
const windowStateNotices = createWindowStateNotices(() =>
  sendToWindow(mainWindow, WINDOW_STATE_NOTICE_CHANNEL),
);
const shownMainWindow = (): BrowserWindow | null => startupReveal.shown()?.win ?? null;

const packagedService = createPackagedService({
  appVersion: app.getVersion(),
  browserBridge: () =>
    browserBridge ? { url: browserBridge.url, token: browserBridge.token } : undefined,
  shuttingDown: () => voluntaryQuit.inProgress || preparingUpdate || sidecarStopPromise !== null,
  adopt: adoptSidecar,
  publish: (status) => sendToWindow(mainWindow, "service:status", status),
});
const serviceSupervisor = packagedService.supervisor;

const closeCoordinator = createCloseCoordinator({
  renderer: {
    // A window still starting hidden has no app yet to ask.
    canAnswer: () => rendererHealth.canAnswer(shownMainWindow()),
    ask: (request) => sendToWindow(mainWindow, "app:close-requested", request),
  },
  finish: finishClose,
  reportUnanswered: (request, reason) =>
    console.warn(
      `${request.quitting ? "Quitting" : "Closing the window"} without confirmation: ${reason}.`,
    ),
});

// A crashed or hung renderer cannot confirm a close; a waiting one goes ahead.
const rendererHealth = new RendererHealth(() => closeCoordinator.rendererLost());

function requestQuit(): void {
  if (voluntaryQuit.inProgress || preparingUpdate || shutdownReady) return;
  closeCoordinator.request(true);
}

function createWindow(): BrowserWindow {
  allowClose = false;
  const main = createMainBrowserWindow(windowStateNotices);
  const { win } = main;
  installServiceTransport(win.webContents.session, () => mainWindow);
  secureWebContents(win.webContents);
  installContextMenu(win, win.webContents);
  installDefaultRendererCrashRecovery(win);

  win.on("close", (event) => {
    if (allowClose || shutdownReady) return;
    event.preventDefault();
    if (windowCloseQuits(process.platform)) requestQuit();
    else if (!voluntaryQuit.inProgress && !preparingUpdate) closeCoordinator.request(false);
  });
  rendererHealth.watch(win);
  // The window's own focus, which stays put while a guest view (a custom tab,
  // a browser pane) has it; the renderer's document reports that as a blur.
  win.on("focus", () => sendToWindow(win, "window:focus-changed", true));
  win.on("blur", () => sendToWindow(win, "window:focus-changed", false));
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    startupReveal.forget(main);
    // Guests belong to this window's placeholders; the window (and so the
    // views' parent) is already gone, so they are only closed here.
    pluginTabs?.destroyAll();
    // The island mirrors this window's state; without it there is nothing to show.
    void notch?.setEnabled(false);
  });
  win.webContents.on("did-start-navigation", (details) => {
    clearRegisteredFilePaths();
    // A renderer reload drops every placeholder; orphaned guests would paint over the new UI.
    if (details.isMainFrame && !details.isSameDocument) {
      pluginTabs?.destroyAll();
      browserManager?.clearRendererLayout();
      // A reload took any open confirmation with it.
      closeCoordinator.rendererReset();
    }
  });

  startupReveal.track(main);
  const loadTarget = rendererLoadTarget();
  if (loadTarget.kind === "url") void win.loadURL(loadTarget.value);
  else void win.loadFile(loadTarget.value);
  return win;
}

function finishClose(request: AppCloseRequest, answer: AppCloseAnswer): Promise<void> | void {
  if (voluntaryQuit.inProgress || preparingUpdate || shutdownReady) return;
  if (request.quitting) {
    return voluntaryQuit.run(() => quitVoluntarily(answer)).catch(handleShutdownFailure);
  }
  const closingWindow = mainWindow;
  return Promise.resolve(browserManager?.prepareForWindowClose())
    .then(() => {
      if (voluntaryQuit.inProgress || preparingUpdate) return;
      allowClose = true;
      rendererHealth.closeNow(closingWindow);
    })
    .catch(handleShutdownFailure);
}

function wireMainProcess(): void {
  if (!ipcRegistered) {
    registerIpc({ getMainWindow: () => mainWindow });
    registerMeshPeerPinsIpc(() => mainWindow);
    registerAppLifecycleIpc({
      getMainWindow: () => mainWindow,
      appClose: {
        confirm: closeCoordinator.confirm,
        acknowledge: closeCoordinator.acknowledge,
        cancel: closeCoordinator.cancel,
        requestQuit,
      },
      service: { status: serviceSupervisor.status, restart: serviceSupervisor.restart },
      firstFrame: startupReveal.firstFrame,
      windowStateNotices: windowStateNotices.drain,
    });
    ipcRegistered = true;
  }
  notch ??= registerNotchIpc(() => mainWindow);
  pluginTabs ??= registerPluginTabIpc({
    getMainWindow: () => mainWindow,
    preloadPath: path.join(__dirname, "../preload/plugin-tab.js"),
  });
  if (!browserIpcRegistered) {
    browserManager = registerBrowserIpc({
      getMainWindow: () => mainWindow,
      onSuppressed: (value) => pluginTabs?.setSuppressed(value),
      onNativeViewOcclusions: (bounds) => pluginTabs?.setNativeViewOcclusions(bounds),
    });
    browserIpcRegistered = true;
  }
  if (!themeEventsRegistered) {
    registerThemeEvents(() => mainWindow);
    themeEventsRegistered = true;
  }
  if (!powerRegistered) {
    registerPower({ getMainWindow: () => mainWindow });
    powerRegistered = true;
  }
  if (!updaterRegistered) {
    registerAutoUpdaterIpc({
      getMainWindow: () => mainWindow,
      prepareInstallUpdate: prepareForUpdateInstall,
    });
    updaterRegistered = true;
  }
}

async function bootstrap(): Promise<void> {
  startupLanguage = initializeStartupLanguage();
  if (!app.isPackaged) {
    // Already loaded at module scope (see the `userData` block below); this is
    // where a failure becomes reportable. Throwing at module scope would land
    // before `whenReady`, outside the startup-recovery catch, and kill the app
    // with nothing on screen at all.
    if (devProfile?.envError) throw devProfile.envError;
    console.info(`Loaded env from ${devProfile?.envPath}`);
  }
  installCsp();
  // The window loads first, then the service starts beside it: its renderer
  // waits for the runtime config (`ipc.ts`), and the window shows once the app
  // has painted (`startup-reveal.ts`). The menu and the splash's timer come after.
  wireMainProcess();
  mainWindow = createWindow();
  browserBridge = await startAgentBrowserBridge(
    () => browserManager,
    () => mainWindow,
  );
  if (voluntaryQuit.inProgress || shutdownReady) return;
  const runtime = prepareRuntime();
  // The bootstrap reports a failed startup. Quit still waits for it to
  // finish so a sidecar cannot come up behind the quit.
  runtimeStarting = runtime.then(
    () => undefined,
    () => undefined,
  );
  await startupLanguage;
  startApplicationMenu(requestQuit);
  startupSplash.schedule(splashDelayMs(process.uptime()));
  await runtime;
  if (shutdownReady) return;
  startupReveal.runtimeReady();
  // Once the service is up, as before the window opened beside it: a failed
  // startup checks for no update, and none competes with the migrations.
  initAutoUpdater({ getMainWindow: () => mainWindow });
  void cli().handleArgv(process.argv).then(focusForCliRequest);
  void cli().refreshInstalledCommand();
}

installMainTelemetry();

app.setAppUserModelId(app.isPackaged ? "com.cadencr.desktop" : "com.cadencr.desktop.dev");

if (!app.isPackaged) {
  app.setName("Cadencr Dev");
  // `.env` is loaded in here rather than in `bootstrap()`: it carries the
  // per-worktree profile suffix, and the instance lock below is keyed on the
  // resulting `userData` path, so anything that lands in `process.env` after
  // `app.whenReady()` arrives too late. See `resolveDevProfile`.
  devProfile = resolveDevProfile(app.getPath("appData"), loadDevEnv);
  app.setPath("userData", devProfile.userDataPath);
}

// Electron accepts exactly one privileged-scheme registration, before `ready`:
// every privileged scheme belongs in this single call.
protocol.registerSchemesAsPrivileged([PLUGIN_TAB_PRIVILEGED_SCHEME]);

configureLinuxOzonePlatform(app.commandLine, process.platform);

// A second launch has already handed its argv to the running app inside
// `requestSingleInstanceLock`: leave at once (a throw opened a blocking dialog).
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.exit(0);
registerSecondInstance({
  getMainWindow: shownMainWindow,
  getSplashWindow: startupSplash.visibleWindow,
  reopenWindow: () => ipcRegistered && sidecarStopPromise === null && reopenMainWindow(),
  handleCliArgv: (argv) => cli().handleArgv(argv),
});

app
  .whenReady()
  .then(() => (primaryInstance ? bootstrap() : undefined))
  .catch(async (error: unknown) => {
    await startupLanguage;
    const message = error instanceof Error ? error.message : String(error);
    const recovery = buildStartupRecovery({
      appVersion: app.getVersion(),
      getDbPath: startupRecoveryDbPath,
      message,
      now: new Date(),
      platform: process.platform,
    });
    // The splash first: on Linux, closing the last window quits the app.
    const shown = startupSplash.showError(recovery);
    // A window still loading behind the splash would never get its service.
    mainWindow?.destroy();
    if (!shown) {
      dialog.showErrorBox(recovery.title, recovery.detail);
      app.quit();
    }
  });

app.on("before-quit", (event) => {
  if (shutdownReady) return;
  event.preventDefault();
  requestQuit();
});

async function prepareForUpdateInstall(): Promise<void> {
  if (voluntaryQuit.inProgress || preparingUpdate) {
    throw new Error(t("system.shutdown.alreadyClosing", "Cadencr is already preparing to close."));
  }
  preparingUpdate = true;
  try {
    await browserManager?.prepareForShutdown();
    closeCoordinator.cancel();
    await finishExit();
  } finally {
    preparingUpdate = false;
  }
}

async function quitVoluntarily(answer: AppCloseAnswer): Promise<void> {
  await waitForStartupBeforeQuit(runtimeStarting);
  if (serviceSupervisor.status().state === "restarting") {
    throw new Error(
      t(
        "system.shutdown.serviceRestarting",
        "Cadencr is restarting its service. Try quitting again when it is ready.",
      ),
    );
  }
  await voluntaryQuit.prepare({
    service: app.isPackaged ? packagedService : sidecar,
    answer,
    prepareBrowser: async () => browserManager?.saveWorkspaceForQuit(),
    resumeBrowser: () => browserManager?.resumeAfterShutdownAbort(),
  });
  await browserManager
    ?.finishVoluntaryQuit()
    .catch((error: unknown) =>
      console.warn("Could not close Browser downloads while exiting", error),
    );
  await finishExit();
  app.quit();
}

async function finishExit(): Promise<void> {
  allowClose = true;
  serviceSupervisor.stopSupervising();
  shutdownPower();
  powerRegistered = false;
  shutdownAutoUpdater();
  await stopSidecarForExit();
  await stopBrowserBridge().catch((error: unknown) => {
    console.warn("Could not close the browser bridge while exiting", error);
  });
  shutdownReady = true;
}

function handleShutdownFailure(error: unknown): void {
  allowClose = false;
  reportShutdownFailure(error);
}

async function stopBrowserBridge(): Promise<void> {
  if (!browserBridge) return;
  await browserBridge.stop();
  browserBridge = null;
}

async function stopSidecarForExit(): Promise<void> {
  if (!sidecarStopPromise) {
    const currentSidecar = sidecar;
    if (!currentSidecar) return;
    sidecar = null;
    closeAllWindowsForQuit((win) => win === mainWindow && !rendererHealth.canAnswer(win));
    sidecarStopPromise = currentSidecar.stop().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Failed to stop cadencr-service cleanly: ${message}`);
    });
  }
  await sidecarStopPromise;
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/** No app window left (macOS keeps running): open one, as the Dock icon does. */
function reopenMainWindow(): void {
  if (voluntaryQuit.inProgress || preparingUpdate || shutdownReady || sidecarStopPromise) return;
  // The notch island is a window too, but never a reason not to reopen the app.
  const appWindows = BrowserWindow.getAllWindows().filter(
    (win) => notch?.windowForSender(win.webContents.id) !== win,
  );
  if (appWindows.length > 0) return;
  mainWindow = createWindow();
  wireMainProcess();
}
app.on("activate", reopenMainWindow);
