import type { BrowserWindow, OnBeforeSendHeadersListenerDetails, Session } from "electron";
import { blocksUnpinnedConnection } from "./mesh-peer-cors";
import { currentPeerPins, isPinnedPeerUrl } from "./mesh-peer-pins";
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
 * credential. The one token the renderer may send itself is its device token
 * for another machine of the mesh, to that machine's pinned origin only, and
 * never the launch credential.
 */
export function serviceRequestHeaders(
  request: ServiceRequest,
  renderer: ServiceRenderer | null,
  target: RendererTarget,
  config: RuntimeConfig,
  isPeerUrl: (url: string) => boolean = () => false,
): Record<string, string> {
  const headers = { ...request.requestHeaders };
  const peer = isPeerUrl(request.url);
  // Redirects re-enter this hook: never forward an injected bearer to another origin.
  for (const key of Object.keys(headers)) {
    const name = key.toLowerCase();
    if (name === "x-cadencr-token" && (headers[key] === config.authToken || !peer)) {
      delete headers[key];
    }
    // A machine checks a WebSocket's Origin against the pages it trusts, which
    // this app's renderer is not; it then admits it, as any client without a
    // page, on the device token alone.
    if (name === "origin" && peer && request.resourceType === "webSocket") delete headers[key];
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

/**
 * Requests a machine redirected to another origin, by Chromium request id. A
 * redirect keeps the request's custom headers, so it would carry this
 * device's token for that machine (or reach the local service with the launch
 * credential main adds): main refuses it before its headers leave.
 */
export class PeerRedirectGuard {
  private readonly refused = new Set<number>();

  /** At `onBeforeRedirect`: remember a pinned machine's redirect to another origin. */
  noteRedirect(id: number, url: string, redirectUrl: string, isPeerUrl: (url: string) => boolean) {
    if (!isPeerUrl(url) || sameOrigin(url, redirectUrl)) return;
    // Bounded: a redirect whose next hop never comes (aborted) is forgotten in time.
    if (this.refused.size >= 256) this.refused.clear();
    this.refused.add(id);
  }

  /** At the next hop's `onBeforeRequest` / `onBeforeSendHeaders`: true, once, to cancel it. */
  takeRefusal(id: number): boolean {
    return this.refused.delete(id);
  }
}

function sameOrigin(a: string, b: string): boolean {
  if (!URL.canParse(a) || !URL.canParse(b)) return false;
  return asHttpUrl(a).origin === asHttpUrl(b).origin;
}

export function installServiceTransport(
  session: Session,
  getMainWindow: () => BrowserWindow | null,
): void {
  const isPeerUrl = (url: string): boolean => isPinnedPeerUrl(currentPeerPins(), url);
  const redirects = new PeerRedirectGuard();
  const fromApp = (webContentsId: number | undefined): boolean => {
    const win = getMainWindow();
    return win !== null && webContentsId === win.webContents.id;
  };
  // Default renderer session only. Browser profiles and plugin guests use separate sessions.
  // TLS only: the app's own requests (assets, the local service) never hop to main here.
  session.webRequest.onBeforeRequest(
    { urls: ["https://*/*", "wss://*/*"] },
    (details, callback) => {
      const app = fromApp(details.webContentsId);
      callback({
        cancel:
          (app && redirects.takeRefusal(details.id)) ||
          (app && blocksUnpinnedConnection(details.url, details.resourceType, isPeerUrl)),
      });
    },
  );
  session.webRequest.onBeforeRedirect({ urls: ["https://*/*"] }, (details) => {
    if (fromApp(details.webContentsId)) {
      redirects.noteRedirect(details.id, details.url, details.redirectURL, isPeerUrl);
    }
  });
  session.webRequest.onBeforeSendHeaders(
    (details: OnBeforeSendHeadersListenerDetails, callback) => {
      const win = getMainWindow();
      if (!win || details.webContentsId !== win.webContents.id) {
        callback({});
        return;
      }
      // A machine's redirect to plain http (the local service) skips the TLS-only hook above.
      if (redirects.takeRefusal(details.id)) {
        callback({ cancel: true });
        return;
      }
      callback({
        requestHeaders: serviceRequestHeaders(
          details,
          win.webContents,
          rendererLoadTarget(),
          getRuntimeConfig(),
          isPeerUrl,
        ),
      });
    },
  );
}
