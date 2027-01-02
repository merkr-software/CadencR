import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCallback, type ReactElement } from "react";
import { useBrowserViewportBounds } from "./useBrowserViewportBounds";
import {
  clearDesktopBridgeOverrideForTests,
  noopPluginTabs,
  setDesktopBridgeOverrideForTests,
  type CadencrBrowserBridge,
} from "@/lib/desktop-bridge";
import { notifyZoomApplied } from "@/lib/zoom-coordinator";

let animationFrameCallbacks: Array<FrameRequestCallback> = [];

function TestViewport({ visible }: { visible: boolean }): ReactElement | null {
  const ref = useBrowserViewportBounds(7, () => undefined);
  const assignRef = useCallback((node: HTMLDivElement | null): void => ref(node), [ref]);
  return visible ? <div data-testid="viewport" ref={assignRef} /> : null;
}

function bridge(): CadencrBrowserBridge {
  return {
    isElectron: true,
    runtimeConfig: vi.fn(),
    setInterfaceLanguage: vi.fn().mockResolvedValue(undefined),
    refreshMeshPeerPins: vi.fn().mockResolvedValue(undefined),
    readFileBase64: vi.fn(),
    onFileDrop: vi.fn(() => () => undefined),
    revealInFinder: vi.fn(),
    openExternal: vi.fn(),
    openExternalLink: vi.fn(),
    setLinkHoverContext: vi.fn(),
    onOpenLinkFromMenu: vi.fn(),
    pickDirectory: vi.fn(),
    pickImageFile: vi.fn(),
    showSaveDialog: vi.fn(),
    notifyPermission: vi.fn(),
    notify: vi.fn(),
    notifyTest: vi.fn(),
    onNotificationClicked: vi.fn(() => () => undefined),
    onNotificationFailed: vi.fn(() => () => undefined),
    onNotificationFallback: vi.fn(() => () => undefined),
    onCloseRequested: vi.fn(() => () => undefined),
    confirmClose: vi.fn(),
    requestQuit: vi.fn(),
    acknowledgeCloseRequest: vi.fn(() => Promise.resolve()),
    cancelClose: vi.fn(() => Promise.resolve()),
    serviceStatus: vi.fn(() => Promise.resolve({ state: "running" as const })),
    restartService: vi.fn(() => Promise.resolve()),
    onServiceStatus: vi.fn(() => () => undefined),
    exportRendererDiagnostics: vi.fn(async () => ({ canceled: false })),
    reportRendererError: vi.fn(() => Promise.resolve()),
    notchCapabilities: vi.fn(() => Promise.resolve({ supported: false, hardware: false })),
    notchConfigure: vi.fn(() => Promise.resolve()),
    notchPushSnapshot: vi.fn(() => Promise.resolve()),
    notchNotify: vi.fn(() => Promise.resolve()),
    onNotchDismissed: vi.fn(() => () => undefined),
    drainCliRequests: vi.fn(() => Promise.resolve([])),
    onCliRequestsPending: vi.fn(() => () => undefined),
    cliInstallStatus: vi.fn(),
    installCli: vi.fn(),
    uninstallCli: vi.fn(),
    setZoom: vi.fn(),
    setTrafficLightsCenter: vi.fn(() => Promise.resolve()),
    currentTheme: vi.fn(),
    onThemeChange: vi.fn(() => () => undefined),
    setBusy: vi.fn(),
    setRemoteHostAwake: vi.fn(),
    onPowerSuspend: vi.fn(() => () => undefined),
    onPowerResume: vi.fn(() => () => undefined),
    createBrowserTab: vi.fn(),
    listBrowserTabs: vi.fn(),
    listBrowserTabCountsByScope: vi.fn(() => Promise.resolve({})),
    listBrowserDownloads: vi.fn(() =>
      Promise.resolve({ scopeId: 7, downloads: [], activeCount: 0, aggregatePercent: null }),
    ),
    listBrowserDownloadCountsByScope: vi.fn(() => Promise.resolve({})),
    pauseBrowserDownload: vi.fn(),
    resumeBrowserDownload: vi.fn(),
    cancelBrowserDownload: vi.fn(),
    revealBrowserDownload: vi.fn(),
    clearBrowserDownloads: vi.fn(),
    navigateBrowserTab: vi.fn(),
    activateBrowserTab: vi.fn(),
    closeBrowserTab: vi.fn(),
    closeBrowserTabsForScope: vi.fn(),
    duplicateBrowserTab: vi.fn(),
    setBrowserTabPinned: vi.fn(),
    reorderBrowserTab: vi.fn(),
    closeOtherBrowserTabs: vi.fn(),
    reopenLastClosedBrowserTab: vi.fn(),
    listBlockedBrowserPopups: vi.fn(() => Promise.resolve([])),
    allowBrowserPopupOnce: vi.fn(() => Promise.resolve()),
    openBrowserPopupExternally: vi.fn(() => Promise.resolve()),
    dismissBrowserPopup: vi.fn(() => Promise.resolve()),
    setBrowserBounds: vi.fn(() =>
      Promise.resolve({
        tabs: [],
        activeTabId: null,
        error: null,
      }),
    ),
    setBrowserSuppressed: vi.fn(() => Promise.resolve()),
    getBrowserSiteInfo: vi.fn(),
    setBrowserSitePermission: vi.fn(),
    clearBrowserSiteData: vi.fn(),
    setBrowserAgentSharing: vi.fn(),
    resolveBrowserPermissionRequest: vi.fn(),
    listBrowserAgentAccessRequests: vi.fn(() => Promise.resolve([])),
    resolveBrowserAgentAccessRequest: vi.fn(() => Promise.resolve()),
    clearBrowserError: vi.fn(() => Promise.resolve()),
    browserBack: vi.fn(),
    browserForward: vi.fn(),
    browserReload: vi.fn(),
    browserStop: vi.fn(),
    browserZoomIn: vi.fn(),
    browserZoomOut: vi.fn(),
    browserZoomReset: vi.fn(),
    findInBrowserTab: vi.fn(() => Promise.resolve()),
    stopFindingInBrowserTab: vi.fn(() => Promise.resolve()),
    setBrowserGuestShortcuts: vi.fn(() => Promise.resolve()),
    queryBrowserOmnibox: vi.fn(() =>
      Promise.resolve({ history: [], bookmarks: [], historyCount: 0, bookmarkCount: 0 }),
    ),
    onBrowserLibraryChanged: vi.fn(() => () => undefined),
    getBrowserBookmark: vi.fn(() => Promise.resolve(null)),
    removeBrowserHistoryEntry: vi.fn(() => Promise.resolve()),
    clearBrowserHistory: vi.fn(() => Promise.resolve()),
    setBrowserBookmark: vi.fn(() => Promise.resolve(null)),
    toggleBrowserDevTools: vi.fn(),
    setBrowserResponsive: vi.fn(),
    getBrowserScreenshot: vi.fn(),
    selectBrowserElementContext: vi.fn(),
    cancelBrowserElementSelection: vi.fn(),
    resolveBrowserElementSource: vi.fn(),
    removeBrowserCommentBadge: vi.fn(() => Promise.resolve()),
    clearBrowserCommentBadges: vi.fn(() => Promise.resolve()),
    onBrowserState: vi.fn(() => () => undefined),
    onBrowserTabCounts: vi.fn(() => () => undefined),
    onBrowserAgentActivity: vi.fn(() => () => undefined),
    onBrowserDownloadsChanged: vi.fn(() => () => undefined),
    onBrowserDownloadCounts: vi.fn(() => () => undefined),
    onBrowserShortcut: vi.fn(() => () => undefined),
    onBrowserFindResult: vi.fn(() => () => undefined),
    onBrowserCommentBadgeClick: vi.fn(() => () => undefined),
    onBrowserPermissionRequest: vi.fn(() => () => undefined),
    onBrowserPermissionRequestCancelled: vi.fn(() => () => undefined),
    onBrowserAgentAccessRequest: vi.fn(() => () => undefined),
    onBrowserAgentAccessRequestCancelled: vi.fn(() => () => undefined),
    onBrowserPopupRequestsChanged: vi.fn(() => () => undefined),
    checkForUpdates: vi.fn(),
    installUpdate: vi.fn(),
    setInstallWhenAgentsFinish: vi.fn(),
    fetchChangelog: vi.fn(),
    fetchChangelogImage: vi.fn(),
    getUpdateState: vi.fn(),
    onUpdateState: vi.fn(() => () => undefined),
    pluginTabs: noopPluginTabs,
  };
}

function flushAnimationFrames(): void {
  const callbacks = animationFrameCallbacks;
  animationFrameCallbacks = [];
  for (const callback of callbacks) callback(0);
}

describe("useBrowserViewportBounds", () => {
  beforeEach(() => {
    animationFrameCallbacks = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        animationFrameCallbacks.push(callback);
        return animationFrameCallbacks.length;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    Object.defineProperty(Element.prototype, "getBoundingClientRect", {
      configurable: true,
      value: vi.fn(() => ({
        x: 12,
        y: 34,
        width: 640,
        height: 360,
        top: 34,
        left: 12,
        right: 652,
        bottom: 394,
        toJSON: () => ({}),
      })),
    });
  });

  afterEach(() => {
    clearDesktopBridgeOverrideForTests();
    vi.unstubAllGlobals();
  });

  it("reports initial bounds without a permanent animation-frame loop", async () => {
    const mockBridge = bridge();
    setDesktopBridgeOverrideForTests(mockBridge);

    render(<TestViewport visible />);

    flushAnimationFrames();

    await waitFor(() => {
      expect(mockBridge.setBrowserBounds).toHaveBeenCalledWith(
        {
          x: 12,
          y: 34,
          width: 640,
          height: 360,
        },
        7,
      );
    });
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    flushAnimationFrames();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
  });

  it("re-reports unchanged bounds after app zoom is applied", async () => {
    const mockBridge = bridge();
    setDesktopBridgeOverrideForTests(mockBridge);

    render(<TestViewport visible />);

    flushAnimationFrames();
    await waitFor(() => {
      expect(mockBridge.setBrowserBounds).toHaveBeenCalledTimes(1);
    });

    notifyZoomApplied();
    flushAnimationFrames();

    await waitFor(() => {
      expect(mockBridge.setBrowserBounds).toHaveBeenCalledTimes(2);
    });
    expect(mockBridge.setBrowserBounds).toHaveBeenLastCalledWith(
      {
        x: 12,
        y: 34,
        width: 640,
        height: 360,
      },
      7,
    );
  });

  it("disconnects observers and zeroes native bounds when unmounted", async () => {
    const mockBridge = bridge();
    setDesktopBridgeOverrideForTests(mockBridge);
    const { rerender } = render(<TestViewport visible />);

    rerender(<TestViewport visible={false} />);

    await waitFor(() => {
      expect(mockBridge.setBrowserBounds).toHaveBeenCalledWith(
        { x: 0, y: 0, width: 0, height: 0 },
        7,
      );
    });
  });
});
