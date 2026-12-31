import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { toast } from "@/lib/toast";
import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import type { EditorAppearance, SurfaceIdentity, TabContext } from "@cadencr/tab-sdk/protocol";

import { createBrowserViewportBoundsTracker } from "@/components/useBrowserViewportBounds";
import { apiErrorMessage } from "@/lib/api-errors";
import { desktopBridge } from "@/lib/desktop-bridge";
import { PluginTabBroker } from "@/lib/plugin-tabs/broker";
import type { PluginTabBrokerDeps } from "@/lib/plugin-tabs/broker-options";
import type { PluginIdentity } from "@/lib/plugin-tabs/broker-runtime";
import { registerLivePluginTab, reloadLivePluginTab } from "@/lib/plugin-tabs/live-instances";
import { acquirePluginSurfacePresence } from "@/lib/plugin-tabs/surface-presence";
import { ensurePluginTabThemeSync } from "@/lib/plugin-tabs/theme-sync";
import { mountedEditorSurface } from "@/lib/editors/mounted-editor-surface";
import type {
  PluginTabEventType,
  PluginTabOwnShortcut,
  PluginTabReloadFailure,
} from "@/shared/plugin-tab-host";

interface GuestBridgeFailure {
  operation: "open" | "reload" | "reopen";
  cause: unknown;
}

/** Where the guest view of a live instance stands. */
export type GuestPhase =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "recycled" }
  | { kind: "failed"; detail: string | GuestBridgeFailure | PluginTabReloadFailure | null }
  | { kind: "crashed"; detail: string | null };

export function guestFailureDetail(
  detail: Extract<GuestPhase, { kind: "failed" }>["detail"],
  t: UiTranslator,
): string | null {
  if (detail === null || typeof detail === "string") return detail;
  if ("kind" in detail) {
    return t("customTabs.native.unknownInstance", "Unknown custom tab instance: {{id}}", {
      id: detail.instanceId,
    });
  }
  return apiErrorMessage(detail.cause, guestFailureLabel(detail.operation, t));
}

function guestFailureLabel(operation: "open" | "reload" | "reopen", t: UiTranslator): string {
  switch (operation) {
    case "open":
      return t("customTabs.guest.openError", "The tab could not be opened");
    case "reload":
      return t("customTabs.guest.reloadError", "Reload failed");
    case "reopen":
      return t("customTabs.guest.reopenError", "The tab could not be reopened");
  }
}

const LOADING: GuestPhase = { kind: "loading" };

/** The phase a lifecycle event moves the guest to. */
function phaseOf(
  type: Exclude<PluginTabEventType, "shortcut" | "focused" | "blurred">,
  detail: string | undefined,
): GuestPhase {
  switch (type) {
    case "loaded":
      return { kind: "ready" };
    case "load-failed":
      return { kind: "failed", detail: detail ?? null };
    case "crashed":
      return { kind: "crashed", detail: detail ?? null };
    case "recycled":
      return { kind: "recycled" };
  }
}

/**
 * Bridge failures are rare (an IPC to a main process that is always there)
 * but must be visible; one toast id keeps a per-frame call (bounds) from
 * stacking a toast per frame.
 */
function reportBridgeError(error: unknown, what: string): void {
  toast.error(
    translateUi("customTabs.guest.bridgeError", "Custom tab: {{detail}}", { detail: what }),
    {
      id: "plugin-tab-bridge",
      description: apiErrorMessage(
        error,
        translateUi("customTabs.guest.shellError", "The desktop shell did not answer"),
      ),
    },
  );
}

export interface PluginSurfaceOptions {
  instanceId: string;
  /** `null` for a page. */
  featureId: number | null;
  plugin: PluginIdentity;
  /** `null` for a page. */
  context: TabContext | null;
  /** Whether a guest should run at all (desktop, valid, on, built). */
  live: boolean;
  /** The tab is its pane's active tab and the window is visible. */
  visible: boolean;
  /** The placeholder element the native view is laid over. */
  placeholder: HTMLDivElement | null;
  /** The tab's active `tab.json` shortcuts (`plugin.shortcuts` names their ids). */
  shortcuts: readonly PluginTabOwnShortcut[];
  surface?: SurfaceIdentity;
  appearance?: EditorAppearance;
  /** What a page may ask the app for. Read when the guest starts: keep it stable. */
  page?: PluginTabBrokerDeps["page"];
}

export interface PluginSurface {
  phase: GuestPhase;
  reload: () => void;
}

interface StartGuestArgs {
  instanceId: string;
  featureId: number | null;
  pluginId: string;
  page: PluginTabBrokerDeps["page"];
  initial: {
    plugin: PluginIdentity;
    context: TabContext | null;
    visible: boolean;
    surface?: SurfaceIdentity;
    appearance?: EditorAppearance;
  };
  setPhase: (phase: GuestPhase) => void;
  brokerRef: RefObject<PluginTabBroker | null>;
}

/** Open the guest with its broker; returns the teardown (broker + `close`). */
function startGuest({
  instanceId,
  featureId,
  pluginId,
  page,
  initial,
  setPhase,
  brokerRef,
}: StartGuestArgs): () => void {
  const bridge = desktopBridge.pluginTabs;
  ensurePluginTabThemeSync();
  const editor =
    initial.surface?.kind === "editor"
      ? mountedEditorSurface(instanceId, (): PluginTabBroker => broker)
      : undefined;
  const broker: PluginTabBroker = new PluginTabBroker(
    { instanceId, featureId, ...initial },
    { connectionChanged: editor?.connectionChanged, page },
  );
  brokerRef.current = broker;
  setPhase(LOADING);
  const offEvents = bridge.onEvent((event) => {
    if (event.instanceId !== instanceId) return;
    if (event.type === "focused" || event.type === "blurred") {
      broker.setFocused(event.type === "focused");
      return;
    }
    if (event.type === "shortcut") {
      if (event.detail !== undefined) broker.pressShortcut(event.detail);
      return;
    }
    // The page is gone (destroyed under the live-guest cap, crashed, or never
    // loaded): free its socket, subscriptions and grant until a new page
    // brings a new port.
    if (event.type !== "loaded") broker.suspend();
    setPhase(phaseOf(event.type, event.detail));
  });
  const reloadGuest = (): void => {
    void bridge.reload(instanceId).then(
      (failure) => {
        if (failure) setPhase({ kind: "failed", detail: failure });
      },
      (error: unknown) =>
        setPhase({ kind: "failed", detail: { operation: "reload", cause: error } }),
    );
  };
  const offLive = registerLivePluginTab(instanceId, {
    pluginId,
    reload: () => {
      setPhase(LOADING);
      reloadGuest();
    },
    refresh: () => {
      // The service revoked the grant along with the change.
      broker.resetGrant();
      reloadGuest();
    },
    // Only a page is told: a tab reads its settings when it starts.
    configChanged: page ? () => broker.configChanged() : undefined,
  });
  const opened = initial.surface
    ? bridge.open(instanceId, pluginId, { kind: initial.surface.kind })
    : bridge.open(instanceId, pluginId);
  void opened.catch((error: unknown) => {
    setPhase({
      kind: "failed",
      detail: { operation: "open", cause: error },
    });
  });
  return () => {
    offLive();
    offEvents();
    brokerRef.current = null;
    editor?.dispose();
    broker.dispose();
    void bridge
      .close(instanceId)
      .catch((error: unknown) =>
        reportBridgeError(error, translateUi("customTabs.guest.closeError", "close failed")),
      );
  };
}

function useEditorSurfacePresence({
  featureId,
  instanceId,
  live,
  plugin,
  surface,
}: PluginSurfaceOptions): void {
  const pluginId = plugin.id;
  const isEditor = surface?.kind === "editor";
  const hasBackend = plugin.hasBackend;
  const name = plugin.name;
  useEffect(() => {
    if (!live || !isEditor || !hasBackend || featureId === null) return;
    return acquirePluginSurfacePresence({ instanceId, pluginId, featureId, name });
  }, [featureId, hasBackend, instanceId, isEditor, live, name, pluginId]);
}

/** Matched in the main process, which forgets them when the guest closes. */
function useGuestShortcuts({ instanceId, live, shortcuts }: PluginSurfaceOptions): void {
  useEffect(() => {
    if (!live) return;
    void desktopBridge.pluginTabs
      .setTabShortcuts(instanceId, shortcuts)
      .catch((error: unknown) =>
        reportBridgeError(
          error,
          translateUi("customTabs.guest.shortcutsError", "its shortcuts could not be set"),
        ),
      );
  }, [instanceId, live, shortcuts]);
}

/**
 * Lifecycle of one guest (docs/CUSTOM_TABS.md §5): broker, `open`/`close`,
 * host events, bounds over the placeholder and visibility. The native view
 * is shown only once its page has loaded — until then (and after a failure)
 * the placeholder's overlay is what the user sees.
 */
export function usePluginSurface(options: PluginSurfaceOptions): PluginSurface {
  const {
    instanceId,
    featureId,
    plugin,
    context,
    live,
    visible,
    placeholder,
    surface,
    appearance,
    page,
  } = options;
  const [phase, setPhase] = useState<GuestPhase>(LOADING);
  const brokerRef = useRef<PluginTabBroker | null>(null);
  const latest = useRef({ plugin, context, visible, surface, appearance });
  latest.current = { plugin, context, visible, surface, appearance };
  const pluginId = plugin.id;

  useEffect(() => {
    if (!live) return;
    return startGuest({
      instanceId,
      featureId,
      pluginId,
      page,
      initial: latest.current,
      setPhase,
      brokerRef,
    });
  }, [featureId, instanceId, live, page, pluginId]);

  useEditorSurfacePresence(options);
  useGuestShortcuts(options);

  useEffect(() => {
    brokerRef.current?.setContext(context);
  }, [context]);

  useEffect(() => {
    brokerRef.current?.setPlugin(plugin);
  }, [plugin]);

  useEffect(() => {
    if (appearance) brokerRef.current?.setEditorAppearance(appearance);
  }, [appearance]);

  // Over the live-guest cap a hidden guest is destroyed; showing it again
  // recreates it.
  const recycled = phase.kind === "recycled";
  useEffect(() => {
    if (!live || !visible || !recycled) return;
    setPhase(LOADING);
    const descriptor = latest.current.surface;
    const opened = descriptor
      ? desktopBridge.pluginTabs.open(instanceId, pluginId, { kind: descriptor.kind })
      : desktopBridge.pluginTabs.open(instanceId, pluginId);
    void opened.catch((error: unknown) => {
      setPhase({
        kind: "failed",
        detail: { operation: "reopen", cause: error },
      });
    });
  }, [instanceId, live, pluginId, recycled, visible]);

  // Only while shown: a hidden guest needs no bounds, and the tracker's
  // window scroll listener would force a layout per scroll for every one.
  // `attach` syncs at once, so bounds are fresh as soon as the tab shows.
  useEffect(() => {
    if (!live || !visible || !placeholder) return;
    const tracker = createBrowserViewportBoundsTracker({
      onBounds: (bounds) => {
        void desktopBridge.pluginTabs
          .setBounds(instanceId, bounds)
          .catch((error: unknown) =>
            reportBridgeError(error, translateUi("customTabs.guest.layoutError", "layout failed")),
          );
      },
    });
    tracker.attach(placeholder);
    return () => tracker.dispose();
  }, [instanceId, live, placeholder, visible]);

  const shown = live && visible && phase.kind === "ready";
  useEffect(() => {
    if (!live) return;
    void desktopBridge.pluginTabs
      .setVisible(instanceId, shown)
      .catch((error: unknown) =>
        reportBridgeError(
          error,
          translateUi("customTabs.guest.visibilityError", "show/hide failed"),
        ),
      );
  }, [instanceId, live, shown]);

  useEffect(() => {
    brokerRef.current?.setVisible(live && visible);
  }, [live, visible]);

  const reload = useCallback(() => {
    reloadLivePluginTab(instanceId);
  }, [instanceId]);

  return useMemo(() => ({ phase, reload }), [phase, reload]);
}
