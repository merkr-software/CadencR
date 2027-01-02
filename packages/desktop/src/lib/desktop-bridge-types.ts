import type { DiagnosticContext } from "@/shared/renderer-diagnostics";
import type {
  NotchCapabilities,
  NotchConfig,
  NotchFeatureRef,
  NotchNotification,
  NotchSnapshot,
} from "@/shared/notch";
import type { CliInstallOptions, CliInstallStatus, CliRendererItem } from "@/shared/cli-bridge";
import type { RendererErrorReportPayload } from "@/shared/renderer-error";
import type { ChangelogImageBytes, UpdateSnapshot } from "@/shared/update-state";
import type { LinkHoverContext, LinkMenuOpenPayload } from "@/lib/link-routing";
import type {
  BrowserBounds,
  BrowserBookmark,
  BrowserCommentBadgeClick,
  BrowserDownloadSnapshot,
  BrowserElementContext,
  BrowserFindRequest,
  BrowserFindResult,
  BrowserGuestShortcutBindings,
  BrowserLibraryChange,
  BrowserOmniboxQueryResult,
  BrowserPopupRequest,
  BrowserShortcut,
  BrowserSiteInfo,
  BrowserSitePermission,
  BrowserSitePermissionDecision,
  BrowserSitePermissionRequest,
  BrowserStateSnapshot,
  BrowserTabMetadata,
  BrowserAgentAccessRequest,
  BrowserAgentActivity,
} from "@/shared/browser-types";
import type { BrowserElementSource } from "@/shared/browser-source";
import type { BrowserResponsiveRequest } from "@/shared/browser-responsive";
import type { PluginTabsBridge } from "@/shared/plugin-tab-host";

export interface RuntimeConfig {
  baseUrl: string;
  preferredLanguages?: readonly string[];
}

type RouteType = "session";
export type DesktopTheme = "light" | "dark";

/** A notification's click: a conversation of this machine, or one running on another machine. */
export type NotificationClickPayload =
  | { route_type: RouteType; feature_id: number; project_id: number }
  | { route_type: "machine"; machine_id: string; conversation_uuid: string };

export interface NotificationFallbackPayload {
  title: string;
  body: string;
  click: NotificationClickPayload | null;
}

/**
 * Where an agent-finished notification should be rendered. `"off"` is
 * resolved in the renderer (we just skip the bridge call entirely), so
 * the bridge only ever sees these two modes.
 */
type NotifyMode = "native" | "in_app";

export type NotifyBridgeOptions = {
  title: string;
  body: string;
  mode: NotifyMode;
} & (
  | { routeType: RouteType; featureId: number; projectId: number }
  | { routeType: "machine"; machineId: string; conversationUuid: string }
);

export interface FileDropItem {
  handle: string;
  name: string;
}

export interface FileDropPayload {
  type: "enter" | "leave" | "drop" | "error";
  files: FileDropItem[];
  targetPromptId?: string;
  message?: string;
}

export type { RendererErrorReportPayload } from "@/shared/renderer-error";
import type { AppCloseAnswer, AppCloseRequest } from "@/shared/app-close";
import type { ServiceStatus } from "@/shared/service-status";
import type {
  MeshPeerFetchRequest,
  MeshPeerFetchResponse,
  MeshPeerSocketEvent,
  MeshPeerSocketHandle,
  MeshPeerSocketRequest,
} from "@/shared/mesh-peer-wire";

export interface CadencrDesktopBridge {
  isElectron: boolean;
  usesCustomWindowControls?: boolean;
  runtimeConfig: () => Promise<RuntimeConfig>;
  /**
   * The app painted its first useful frame on `background` (`#rrggbb`): the
   * desktop shell shows its window, which opened hidden. Desktop only.
   */
  reportFirstFrame?: (background: string | null) => void;
  setInterfaceLanguage: (locale: string) => Promise<void>;
  /**
   * The paired machines changed: the desktop shell reads them from the local
   * service again and trusts exactly their origins with their certificates.
   * A browser has nothing to pin (no-op).
   */
  refreshMeshPeerPins: () => Promise<void>;
  /**
   * Desktop only: a call to a paired machine's https origin, made by the
   * desktop shell over a connection whose certificate it checked for that
   * machine at that exact origin. A browser calls the machine itself (absent).
   */
  meshPeerFetch?: (id: string, request: MeshPeerFetchRequest) => Promise<MeshPeerFetchResponse>;
  abortMeshPeerFetch?: (id: string) => void;
  /** Desktop only: a WebSocket to a paired machine, opened and checked the same way. */
  openMeshPeerSocket?: (
    request: MeshPeerSocketRequest,
    onEvent: (event: MeshPeerSocketEvent) => void,
  ) => MeshPeerSocketHandle;
  readFileBase64: (handle: string) => Promise<string>;
  suppressNextNativeContextMenu?: () => void;
  onFileDrop: (cb: (payload: FileDropPayload) => void) => () => void;
  revealInFinder: (path: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  /** User-initiated open in the default browser, including local HTTP and documents. */
  openExternalLink: (url: string) => Promise<void>;
  setLinkHoverContext: (context: LinkHoverContext | null) => Promise<void>;
  onOpenLinkFromMenu: (cb: (payload: LinkMenuOpenPayload) => void) => () => void;
  pickDirectory: () => Promise<string | null>;
  pickImageFile: () => Promise<string | null>;
  showSaveDialog: (opts: { defaultPath: string; title?: string }) => Promise<string | null>;
  notifyPermission: () => Promise<boolean>;
  notify: (opts: NotifyBridgeOptions) => Promise<void>;
  notifyTest: () => Promise<void>;
  onNotificationClicked: (cb: (payload: NotificationClickPayload) => void) => () => void;
  onNotificationFailed: (cb: (payload: { reason: string }) => void) => () => void;
  onNotificationFallback: (cb: (payload: NotificationFallbackPayload) => void) => () => void;
  onCloseRequested: (cb: (request: AppCloseRequest) => void) => () => void;
  /** Carry out the close waiting on the user, with their answer for a quit. */
  confirmClose: (id: number, answer: AppCloseAnswer) => Promise<void>;
  /** The close request arrived and the confirmation is on screen. */
  acknowledgeCloseRequest: (id: number) => Promise<void>;
  /** The user kept the app open: main forgets the close it was waiting on. */
  cancelClose: (id: number) => Promise<void>;
  requestQuit: () => Promise<void>;
  /** The packaged service as main supervises it (always running off the shell). */
  serviceStatus: () => Promise<ServiceStatus>;
  restartService: () => Promise<void>;
  onServiceStatus: (cb: (status: ServiceStatus) => void) => () => void;
  /**
   * The main window's size and position could not be restored or saved
   * (`WindowStateNotice[]`), drained once. Desktop only.
   */
  windowStateNotices?: () => Promise<unknown>;
  /** Main has new window-state notices to drain. Desktop only. */
  onWindowStateNotice?: (cb: () => void) => () => void;
  windowMinimize?: () => Promise<void>;
  windowToggleMaximize?: () => Promise<void>;
  windowClose?: () => Promise<void>;
  exportRendererDiagnostics?: (context: DiagnosticContext) => Promise<{ canceled: boolean }>;
  telemetryRelayStatus?: () => Promise<"idle" | "unavailable" | "frames_unavailable">;
  reportRendererError?: (payload: RendererErrorReportPayload) => Promise<void>;
  setZoom: (factor: number) => Promise<void>;
  /** Centers the macOS traffic lights on a band `center` CSS px from the top; null restores them. */
  setTrafficLightsCenter?: (center: number | null) => Promise<void>;
  currentTheme: () => Promise<DesktopTheme>;
  onThemeChange: (cb: (appearance: DesktopTheme) => void) => () => void;
  setBusy: (busy: boolean) => Promise<void>;
  setRemoteHostAwake: (enabled: boolean) => Promise<void>;
  onPowerSuspend: (cb: () => void) => () => void;
  onPowerResume: (cb: () => void) => () => void;
  /**
   * Whether the app window has focus, also while a guest view inside it (a
   * custom tab, a browser pane) holds it. Desktop only: in a browser the
   * document's own focus is the window's.
   */
  isWindowFocused?: () => Promise<boolean>;
  onWindowFocusChange?: (cb: (focused: boolean) => void) => () => void;
  /** The main process's update state: read it on mount, then follow `onUpdateState`. */
  getUpdateState: () => Promise<UpdateSnapshot>;
  onUpdateState: (cb: (snapshot: UpdateSnapshot) => void) => () => void;
  /** Starts a check; resolves with the state the main process moved to. */
  checkForUpdates: () => Promise<UpdateSnapshot>;
  installUpdate: () => Promise<void>;
  /** Sets or clears the wish to install once agents finish; resolves with the new state. */
  setInstallWhenAgentsFinish: (pending: boolean) => Promise<UpdateSnapshot>;
  fetchChangelog: (version: string) => Promise<string | null>;
  /** Bytes of an image committed to Cadencr's repo and referenced by release notes. */
  fetchChangelogImage: (src: string) => Promise<ChangelogImageBytes>;
}

export interface CadencrBrowserBridge extends CadencrDesktopBridge {
  exportRendererDiagnostics: (context: DiagnosticContext) => Promise<{ canceled: boolean }>;
  telemetryRelayStatus?: () => Promise<"idle" | "unavailable" | "frames_unavailable">;
  reportRendererError: (payload: RendererErrorReportPayload) => Promise<void>;
  setTrafficLightsCenter: (center: number | null) => Promise<void>;
  // The macOS notch island; the browser fallback resolves them as unsupported.
  notchCapabilities: () => Promise<NotchCapabilities>;
  notchConfigure: (config: NotchConfig) => Promise<void>;
  notchPushSnapshot: (snapshot: NotchSnapshot) => Promise<void>;
  notchNotify: (notification: NotchNotification) => Promise<void>;
  onNotchDismissed: (cb: (ref: NotchFeatureRef) => void) => () => void;
  // The `cadencr` command line; off the shell no request ever arrives.
  drainCliRequests: () => Promise<CliRendererItem[]>;
  onCliRequestsPending: (cb: () => void) => () => void;
  cliInstallStatus: () => Promise<CliInstallStatus>;
  installCli: (options: CliInstallOptions) => Promise<CliInstallStatus>;
  uninstallCli: () => Promise<CliInstallStatus>;
  createBrowserTab: (
    url?: string,
    profileId?: string,
    scopeId?: number | null,
  ) => Promise<BrowserTabMetadata>;
  listBrowserTabs: (scopeId?: number | null) => Promise<BrowserStateSnapshot>;
  listBrowserTabCountsByScope: () => Promise<Record<number, number>>;
  navigateBrowserTab: (tabId: string, url: string) => Promise<BrowserTabMetadata>;
  activateBrowserTab: (tabId: string) => Promise<BrowserTabMetadata>;
  closeBrowserTab: (tabId: string) => Promise<BrowserStateSnapshot>;
  closeBrowserTabsForScope: (scopeId: number) => Promise<BrowserStateSnapshot>;
  duplicateBrowserTab: (tabId: string) => Promise<BrowserTabMetadata>;
  setBrowserTabPinned: (tabId: string, pinned: boolean) => Promise<BrowserStateSnapshot>;
  reorderBrowserTab: (tabId: string, targetIndex: number) => Promise<BrowserStateSnapshot>;
  closeOtherBrowserTabs: (tabId: string) => Promise<BrowserStateSnapshot>;
  reopenLastClosedBrowserTab: (scopeId: number) => Promise<BrowserTabMetadata | null>;
  listBrowserDownloads: (scopeId: number) => Promise<BrowserDownloadSnapshot>;
  listBrowserDownloadCountsByScope: () => Promise<Record<number, number>>;
  pauseBrowserDownload: (scopeId: number, id: string) => Promise<BrowserDownloadSnapshot>;
  resumeBrowserDownload: (scopeId: number, id: string) => Promise<BrowserDownloadSnapshot>;
  cancelBrowserDownload: (scopeId: number, id: string) => Promise<BrowserDownloadSnapshot>;
  revealBrowserDownload: (scopeId: number, id: string) => Promise<void>;
  clearBrowserDownloads: (scopeId: number) => Promise<BrowserDownloadSnapshot>;
  listBlockedBrowserPopups: (scopeId: number) => Promise<BrowserPopupRequest[]>;
  allowBrowserPopupOnce: (requestId: string) => Promise<void>;
  openBrowserPopupExternally: (requestId: string) => Promise<void>;
  dismissBrowserPopup: (requestId: string) => Promise<void>;
  setBrowserBounds: (
    bounds: BrowserBounds,
    scopeId?: number | null,
  ) => Promise<BrowserStateSnapshot>;
  setBrowserSuppressed: (value: boolean) => Promise<void>;
  getBrowserSiteInfo: (tabId: string) => Promise<BrowserSiteInfo>;
  setBrowserSitePermission: (
    tabId: string,
    origin: string,
    permission: BrowserSitePermission,
    decision: BrowserSitePermissionDecision,
  ) => Promise<BrowserSiteInfo>;
  clearBrowserSiteData: (tabId: string, origin: string) => Promise<BrowserSiteInfo>;
  setBrowserAgentSharing: (
    tabId: string,
    origin: string,
    shared: boolean,
  ) => Promise<BrowserSiteInfo>;
  resolveBrowserPermissionRequest: (requestId: string, allowed: boolean) => Promise<void>;
  listBrowserAgentAccessRequests: (scopeId: number) => Promise<BrowserAgentAccessRequest[]>;
  resolveBrowserAgentAccessRequest: (requestId: string, allowed: boolean) => Promise<void>;
  clearBrowserError: (scopeId: number | null, tabId?: string | null) => Promise<void>;
  browserBack: (tabId: string) => Promise<void>;
  browserForward: (tabId: string) => Promise<void>;
  browserReload: (tabId: string) => Promise<void>;
  browserStop: (tabId: string) => Promise<void>;
  browserZoomIn: (tabId: string) => Promise<void>;
  browserZoomOut: (tabId: string) => Promise<void>;
  browserZoomReset: (tabId: string) => Promise<void>;
  findInBrowserTab: (tabId: string, request: BrowserFindRequest) => Promise<void>;
  stopFindingInBrowserTab: (tabId: string, focusPage: boolean) => Promise<void>;
  setBrowserGuestShortcuts: (bindings: BrowserGuestShortcutBindings) => Promise<void>;
  queryBrowserOmnibox: (query: string, limit?: number) => Promise<BrowserOmniboxQueryResult>;
  getBrowserBookmark: (url: string) => Promise<BrowserBookmark | null>;
  removeBrowserHistoryEntry: (id: string) => Promise<void>;
  clearBrowserHistory: () => Promise<void>;
  setBrowserBookmark: (tabId: string, bookmarked: boolean) => Promise<BrowserBookmark | null>;
  toggleBrowserDevTools: (tabId: string) => Promise<BrowserTabMetadata>;
  setBrowserResponsive: (
    tabId: string,
    request: BrowserResponsiveRequest,
  ) => Promise<BrowserTabMetadata>;
  getBrowserScreenshot: (tabId: string) => Promise<string>;
  /** `null` when the user cancels. */
  selectBrowserElementContext: (
    tabId: string,
    anchorId: string,
  ) => Promise<BrowserElementContext | null>;
  cancelBrowserElementSelection: (tabId: string) => Promise<void>;
  /** For a context returned with `sourcePending`. */
  resolveBrowserElementSource: (
    tabId: string,
    anchorId: string,
  ) => Promise<BrowserElementSource | null>;
  removeBrowserCommentBadge: (tabId: string, anchorId: string) => Promise<void>;
  clearBrowserCommentBadges: (tabId: string) => Promise<void>;
  onBrowserState: (cb: (state: BrowserStateSnapshot) => void) => () => void;
  onBrowserTabCounts: (cb: (counts: Record<number, number>) => void) => () => void;
  onBrowserAgentActivity: (cb: (activity: BrowserAgentActivity) => void) => () => void;
  onBrowserShortcut: (cb: (shortcut: BrowserShortcut) => void) => () => void;
  onBrowserFindResult: (cb: (result: BrowserFindResult) => void) => () => void;
  onBrowserLibraryChanged: (cb: (change: BrowserLibraryChange) => void) => () => void;
  onBrowserCommentBadgeClick: (cb: (event: BrowserCommentBadgeClick) => void) => () => void;
  onBrowserPermissionRequest: (cb: (request: BrowserSitePermissionRequest) => void) => () => void;
  onBrowserPermissionRequestCancelled: (cb: (event: { requestId: string }) => void) => () => void;
  onBrowserAgentAccessRequest: (cb: (request: BrowserAgentAccessRequest) => void) => () => void;
  onBrowserAgentAccessRequestCancelled: (cb: (event: { requestId: string }) => void) => () => void;
  onBrowserPopupRequestsChanged: (cb: (event: { scopeId: number }) => void) => () => void;
  onBrowserDownloadsChanged: (cb: (snapshot: BrowserDownloadSnapshot) => void) => () => void;
  onBrowserDownloadCounts: (cb: (counts: Record<number, number>) => void) => () => void;
  /**
   * Native guest views for custom tabs (docs/CUSTOM_TABS.md §5); no-ops off the
   * desktop shell. Each guest load also delivers the renderer's end of that
   * instance's MessageChannel — not through this object (contextBridge can't
   * carry ports) but as a `window` "message" event whose `data` is a
   * `PluginTabPortMessage` (`type === PLUGIN_TAB_PORT_MESSAGE_TYPE`; both live in
   * `@/shared/plugin-tab-host`) with `event.source === window` and the port
   * in `event.ports[0]`.
   */
  pluginTabs: PluginTabsBridge;
}

declare global {
  interface Window {
    cadencr?: Partial<CadencrBrowserBridge>;
  }
}
