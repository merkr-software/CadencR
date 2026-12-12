import { translateUi } from "@/lib/i18n/ui";
import { unavailableCliStatus } from "@/shared/cli-install-copy";
import { browserTelemetryRelayStatus } from "./telemetry-relay";
import { persistBrowserDiagnostic, exportBrowserDiagnostics } from "./renderer-diagnostics-browser";
import { isSafeExternalUrl, isUserOpenableUrl } from "@/lib/safe-url";
import type { PluginTabsBridge } from "@/shared/plugin-tab-host";
import { INITIAL_UPDATE_SNAPSHOT } from "@/shared/update-state";
import type { CadencrBrowserBridge, DesktopTheme } from "./desktop-bridge-types";

export type {
  BrowserBounds,
  BrowserBookmark,
  BrowserAgentAccess,
  BrowserAgentAccessRequest,
  BrowserCommentBadgeClick,
  BrowserConsoleEntry,
  BrowserDownload,
  BrowserDownloadSnapshot,
  BrowserDownloadState,
  BrowserElementContext,
  BrowserFindRequest,
  BrowserFindResult,
  BrowserGuestShortcutBindings,
  BrowserHistoryEntry,
  BrowserLibraryChange,
  BrowserOmniboxQueryResult,
  BrowserNetworkEntry,
  BrowserProfileMetadata,
  BrowserPopupRequest,
  BrowserSiteInfo,
  BrowserSitePermission,
  BrowserSitePermissionDecision,
  BrowserSitePermissionRequest,
  BrowserShortcut,
  BrowserStateSnapshot,
  BrowserTabError,
  BrowserTabErrorKind,
  BrowserTabMetadata,
} from "@/shared/browser-types";
export type {
  BrowserResponsiveColorScheme,
  BrowserResponsivePreset,
  BrowserResponsiveRequest,
  BrowserResponsiveState,
} from "@/shared/browser-responsive";
export type {
  CadencrBrowserBridge,
  CadencrDesktopBridge,
  DesktopTheme,
  FileDropItem,
  FileDropPayload,
  NotificationClickPayload,
  NotificationFallbackPayload,
  NotifyBridgeOptions,
  NotifyMode,
  RendererErrorReportPayload,
  RouteType,
  RuntimeConfig,
} from "./desktop-bridge-types";

let bridgeOverride: Partial<CadencrBrowserBridge> | null = null;

function browserTheme(): DesktopTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function unavailable(name: string): Promise<never> {
  return Promise.reject(new Error(`${name} is only available in the desktop shell.`));
}

// Custom tabs are desktop-only in v1 (the remote SPA shows a placeholder), so
// off the shell every call resolves as a no-op — like browser suppression —
// and no event or port ever arrives.
export const noopPluginTabs: PluginTabsBridge = {
  open: () => Promise.resolve(),
  setBounds: () => Promise.resolve(),
  setVisible: () => Promise.resolve(),
  reload: () => Promise.resolve(),
  close: () => Promise.resolve(),
  openDevTools: () => Promise.resolve(),
  focus: () => Promise.resolve(),
  setTheme: () => Promise.resolve(),
  setAppShortcuts: () => Promise.resolve(),
  setTabShortcuts: () => Promise.resolve(),
  onEvent: () => () => undefined,
  onAppShortcut: () => () => undefined,
};

const browserBridge: CadencrBrowserBridge = {
  isElectron: false,
  usesCustomWindowControls: false,
  runtimeConfig: () => unavailable("runtimeConfig"),
  setInterfaceLanguage: () => Promise.resolve(),
  // A browser trusts certificates itself: the user accepts each machine's once.
  refreshMeshPeerPins: () => Promise.resolve(),
  readFileBase64: () => unavailable("readFileBase64"),
  suppressNextNativeContextMenu: () => undefined,
  onFileDrop: () => () => undefined,
  revealInFinder: () => unavailable("revealInFinder"),
  // Opening a URL has a universal browser equivalent (keeps "view compare URL",
  // changelog links, etc. working in a remote tab), but it must enforce the same
  // policy the Electron shell does — reject anything that isn't a credential-free
  // https URL to a non-loopback host — so callers' error handling stays uniform.
  openExternal: (url: string) => {
    if (typeof window === "undefined") return Promise.resolve();
    if (!isSafeExternalUrl(url)) {
      return Promise.reject(
        new Error(
          translateUi(
            "shell.links.externalAddressRequired",
            "Only https:// URLs without credentials or loopback hosts can be opened.",
          ),
        ),
      );
    }
    window.open(url, "_blank", "noopener,noreferrer");
    return Promise.resolve();
  },
  openExternalLink: (url: string) => {
    if (typeof window === "undefined") return Promise.resolve();
    if (!isUserOpenableUrl(url)) {
      return Promise.reject(
        new Error(
          translateUi(
            "shell.links.webAddressRequired",
            "Only http:// and https:// links without credentials can be opened.",
          ),
        ),
      );
    }
    window.open(url, "_blank", "noopener,noreferrer");
    return Promise.resolve();
  },
  // No native context menu outside the desktop shell, so hover context is a
  // no-op and the menu never fires.
  setLinkHoverContext: () => Promise.resolve(),
  onOpenLinkFromMenu: () => () => undefined,
  pickDirectory: () => unavailable("pickDirectory"),
  pickImageFile: () => unavailable("pickImageFile"),
  showSaveDialog: () => unavailable("showSaveDialog"),
  notifyPermission: () => Promise.resolve(false),
  notify: () => Promise.resolve(),
  notifyTest: () => unavailable("notifyTest"),
  onNotificationClicked: () => () => undefined,
  onNotificationFailed: () => () => undefined,
  onNotificationFallback: () => () => undefined,
  onCloseRequested: () => () => undefined,
  confirmClose: () => Promise.resolve(),
  acknowledgeCloseRequest: () => Promise.resolve(),
  cancelClose: () => Promise.resolve(),
  requestQuit: () => Promise.resolve(),
  // Off the shell the service is not this page's to supervise.
  serviceStatus: () => Promise.resolve({ state: "running" }),
  restartService: () => unavailable("restartService"),
  onServiceStatus: () => () => undefined,
  windowMinimize: () => unavailable("windowMinimize"),
  windowToggleMaximize: () => unavailable("windowToggleMaximize"),
  windowClose: () => unavailable("windowClose"),
  telemetryRelayStatus: browserTelemetryRelayStatus,
  reportRendererError: persistBrowserDiagnostic,
  exportRendererDiagnostics: exportBrowserDiagnostics,
  setZoom: () => Promise.resolve(),
  setTrafficLightsCenter: () => Promise.resolve(),
  currentTheme: () => Promise.resolve(browserTheme()),
  onThemeChange: () => () => undefined,
  setBusy: () => Promise.resolve(),
  setRemoteHostAwake: () => Promise.resolve(),
  onPowerSuspend: () => () => undefined,
  onPowerResume: () => () => undefined,
  notchCapabilities: () => Promise.resolve({ supported: false, hardware: false }),
  notchConfigure: () => Promise.resolve(),
  notchPushSnapshot: () => Promise.resolve(),
  notchNotify: () => unavailable("notchNotify"),
  onNotchDismissed: () => () => undefined,
  drainCliRequests: () => Promise.resolve([]),
  onCliRequestsPending: () => () => undefined,
  cliInstallStatus: () => Promise.resolve(unavailableCliStatus("desktop-required")),
  installCli: () => unavailable("installCli"),
  uninstallCli: () => unavailable("uninstallCli"),

  createBrowserTab: () => unavailable("createBrowserTab"),
  listBrowserTabs: () => unavailable("listBrowserTabs"),
  listBrowserTabCountsByScope: () => Promise.resolve({}),
  navigateBrowserTab: () => unavailable("navigateBrowserTab"),
  activateBrowserTab: () => unavailable("activateBrowserTab"),
  closeBrowserTab: () => unavailable("closeBrowserTab"),
  closeBrowserTabsForScope: () => unavailable("closeBrowserTabsForScope"),
  duplicateBrowserTab: () => unavailable("duplicateBrowserTab"),
  setBrowserTabPinned: () => unavailable("setBrowserTabPinned"),
  reorderBrowserTab: () => unavailable("reorderBrowserTab"),
  closeOtherBrowserTabs: () => unavailable("closeOtherBrowserTabs"),
  reopenLastClosedBrowserTab: () => unavailable("reopenLastClosedBrowserTab"),
  listBrowserDownloads: () => unavailable("listBrowserDownloads"),
  listBrowserDownloadCountsByScope: () => unavailable("listBrowserDownloadCountsByScope"),
  pauseBrowserDownload: () => unavailable("pauseBrowserDownload"),
  resumeBrowserDownload: () => unavailable("resumeBrowserDownload"),
  cancelBrowserDownload: () => unavailable("cancelBrowserDownload"),
  revealBrowserDownload: () => unavailable("revealBrowserDownload"),
  clearBrowserDownloads: () => unavailable("clearBrowserDownloads"),
  listBlockedBrowserPopups: () => unavailable("listBlockedBrowserPopups"),
  allowBrowserPopupOnce: () => unavailable("allowBrowserPopupOnce"),
  openBrowserPopupExternally: () => unavailable("openBrowserPopupExternally"),
  dismissBrowserPopup: () => unavailable("dismissBrowserPopup"),
  setBrowserBounds: () => unavailable("setBrowserBounds"),
  // No native browser view exists in a remote/browser tab, so suppression is a
  // no-op (resolve) rather than an error — dialogs never call it expecting work.
  setBrowserSuppressed: () => Promise.resolve(),
  getBrowserSiteInfo: () => unavailable("getBrowserSiteInfo"),
  setBrowserSitePermission: () => unavailable("setBrowserSitePermission"),
  clearBrowserSiteData: () => unavailable("clearBrowserSiteData"),
  setBrowserAgentSharing: () => unavailable("setBrowserAgentSharing"),
  resolveBrowserPermissionRequest: () => unavailable("resolveBrowserPermissionRequest"),
  listBrowserAgentAccessRequests: () => Promise.resolve([]),
  resolveBrowserAgentAccessRequest: () => unavailable("resolveBrowserAgentAccessRequest"),
  clearBrowserError: () => Promise.resolve(),
  browserBack: () => unavailable("browserBack"),
  browserForward: () => unavailable("browserForward"),
  browserReload: () => unavailable("browserReload"),
  browserStop: () => unavailable("browserStop"),
  browserZoomIn: () => unavailable("browserZoomIn"),
  browserZoomOut: () => unavailable("browserZoomOut"),
  browserZoomReset: () => unavailable("browserZoomReset"),
  findInBrowserTab: () => unavailable("findInBrowserTab"),
  stopFindingInBrowserTab: () => unavailable("stopFindingInBrowserTab"),
  setBrowserGuestShortcuts: () => unavailable("setBrowserGuestShortcuts"),
  queryBrowserOmnibox: () => unavailable("queryBrowserOmnibox"),
  getBrowserBookmark: () => unavailable("getBrowserBookmark"),
  removeBrowserHistoryEntry: () => unavailable("removeBrowserHistoryEntry"),
  clearBrowserHistory: () => unavailable("clearBrowserHistory"),
  setBrowserBookmark: () => unavailable("setBrowserBookmark"),
  toggleBrowserDevTools: () => unavailable("toggleBrowserDevTools"),
  setBrowserResponsive: () => unavailable("setBrowserResponsive"),
  getBrowserScreenshot: () => unavailable("getBrowserScreenshot"),
  selectBrowserElementContext: () => unavailable("selectBrowserElementContext"),
  // No native browser view in a remote/browser tab, so badge ops are no-ops.
  removeBrowserCommentBadge: () => Promise.resolve(),
  clearBrowserCommentBadges: () => Promise.resolve(),
  onBrowserState: () => () => undefined,
  onBrowserTabCounts: () => () => undefined,
  onBrowserAgentActivity: () => () => undefined,
  onBrowserShortcut: () => () => undefined,
  onBrowserFindResult: () => () => undefined,
  onBrowserLibraryChanged: () => () => undefined,
  onBrowserCommentBadgeClick: () => () => undefined,
  onBrowserPermissionRequest: () => () => undefined,
  onBrowserPermissionRequestCancelled: () => () => undefined,
  onBrowserAgentAccessRequest: () => () => undefined,
  onBrowserAgentAccessRequestCancelled: () => () => undefined,
  onBrowserPopupRequestsChanged: () => () => undefined,
  onBrowserDownloadsChanged: () => () => undefined,
  onBrowserDownloadCounts: () => () => undefined,
  getUpdateState: () => Promise.resolve(INITIAL_UPDATE_SNAPSHOT),
  checkForUpdates: () => unavailable("checkForUpdates"),
  installUpdate: () => unavailable("installUpdate"),
  setInstallWhenAgentsFinish: () => unavailable("setInstallWhenAgentsFinish"),
  fetchChangelog: () => Promise.resolve(null),
  fetchChangelogImage: () => unavailable("fetchChangelogImage"),
  onUpdateState: () => () => undefined,
  pluginTabs: noopPluginTabs,
};

function resolveBridgeValue(prop: keyof CadencrBrowserBridge): { owner: object; value: unknown } {
  if (bridgeOverride && prop in bridgeOverride) {
    return { owner: bridgeOverride, value: bridgeOverride[prop] };
  }
  if (typeof window !== "undefined" && window.cadencr && prop in window.cadencr) {
    return { owner: window.cadencr, value: window.cadencr[prop] };
  }
  return { owner: browserBridge, value: browserBridge[prop] };
}

export const desktopBridge: CadencrBrowserBridge = new Proxy({} as CadencrBrowserBridge, {
  get(_target: CadencrBrowserBridge, prop: string | symbol): unknown {
    const { owner, value } = resolveBridgeValue(prop as keyof CadencrBrowserBridge);
    return typeof value === "function" ? value.bind(owner) : value;
  },
});

/**
 * True when running inside the Electron desktop shell (preload bridge present).
 * Use to gate native-only affordances — folder pickers, "reveal in Finder",
 * save dialogs, native notifications — that have no browser equivalent, so a
 * remote-browser session doesn't surface buttons that can only reject.
 */
export function isDesktopShell(): boolean {
  return desktopBridge.isElectron;
}

export function setDesktopBridgeOverrideForTests(bridge: Partial<CadencrBrowserBridge>): void {
  bridgeOverride = bridge;
}

export function clearDesktopBridgeOverrideForTests(): void {
  bridgeOverride = null;
}
