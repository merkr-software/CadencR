import type { BrowserWindow, OnBeforeSendHeadersListenerDetails, Session } from "electron";
import { getRuntimeConfig, type RuntimeConfig } from "./runtime-config";
import { isMainRendererFrame, type RendererFrame, type RendererTarget } from "./renderer-trust";
import { rendererLoadTarget } from "./renderer-window-security";

interface ServiceRequest {
  url: string;
  resourceType: string;
  webContentsId?: number;
  frame?: RendererFrame | null;
  requestHeaders: Record<string, string>;
}

interface ServiceRenderer {
  id: number;
  mainFrame: RendererFrame;
}

/**
 * The browser owns bytes, uploads and sockets; only main can add the launch
 * credential, and only to the local service. A token the renderer set itself
 * never leaves: calls to the other machines of the mesh go through main
 * (`mesh-peer-http.ts`), not through this window's network stack.
 */
export function serviceRequestHeaders(
  request: ServiceRequest,
  renderer: ServiceRenderer | null,
  target: RendererTarget,
  config: RuntimeConfig,
): Record<string, string> {
  const headers = { ...request.requestHeaders };
  // Redirects re-enter this hook: never forward an injected bearer to another origin.
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "x-cadencr-token") delete headers[key];
  }
  if (
    !renderer ||
    request.webContentsId !== renderer.id ||
    !isMainRendererFrame(request.frame, renderer.mainFrame, target) ||
    request.resourceType === "mainFrame" ||
    request.resourceType === "subFrame" ||
    Object.keys(headers).some((key) => key.toLowerCase() === "x-cadencr-plugin-token") ||
    !config.authToken ||
    !isServiceRequestUrl(request.url, config.baseUrl)
  ) {
    return headers;
  }
  headers["X-Cadencr-Token"] = config.authToken;
  return headers;
}

/** `url` with a WebSocket scheme read as its HTTP one (`ws` as `http`, `wss` as `https`). */
function asHttpUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  return url;
}

function isServiceRequestUrl(rawUrl: string, baseUrl: string): boolean {
  try {
    const url = asHttpUrl(rawUrl);
    if (url.username || url.password) return false;
    return (
      url.origin === new URL(baseUrl).origin &&
      (url.pathname.startsWith("/api/") || url.pathname === "/ws" || url.pathname === "/health")
    );
  } catch {
    return false;
  }
}

/** What the renderer's code can open (fetch, XHR, sockets, beacons), as Electron names it. */
const CONNECT_TYPES: ReadonlySet<string> = new Set(["xhr", "webSocket", "ping", "other"]);

/**
 * The app window opens no TLS connection of its own: the local service is
 * plain loopback HTTP, and the other machines of the mesh are reached through
 * main, which checks each one's certificate for its exact origin.
 */
export function blocksTlsConnection(url: string, resourceType: string): boolean {
  return CONNECT_TYPES.has(resourceType) && (url.startsWith("https:") || url.startsWith("wss:"));
}

export function installServiceTransport(
  session: Session,
  getMainWindow: () => BrowserWindow | null,
): void {
  const fromApp = (webContentsId: number | undefined): boolean => {
    const win = getMainWindow();
    return win !== null && webContentsId === win.webContents.id;
  };
  // Default renderer session only. Browser profiles and plugin guests use separate sessions.
  // TLS only: the app's own requests (assets, the local service) never hop to main here.
  session.webRequest.onBeforeRequest(
    { urls: ["https://*/*", "wss://*/*"] },
    (details, callback) => {
      callback({
        cancel:
          fromApp(details.webContentsId) && blocksTlsConnection(details.url, details.resourceType),
      });
    },
  );
  session.webRequest.onBeforeSendHeaders(
    (details: OnBeforeSendHeadersListenerDetails, callback) => {
      const win = getMainWindow();
      if (!win || details.webContentsId !== win.webContents.id) {
        callback({});
        return;
      }
      callback({
        requestHeaders: serviceRequestHeaders(
          details,
          win.webContents,
          rendererLoadTarget(),
          getRuntimeConfig(),
        ),
      });
    },
  );
}
