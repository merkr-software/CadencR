import type { RendererTarget } from "./renderer-trust";

type ResponseHeaders = Record<string, string[]>;

const ALLOW_HEADERS = "x-cadencr-token, content-type";
const ALLOW_METHODS = "GET, POST, PUT, DELETE, PATCH";
const CORS_HEADER = /^access-control-allow-(origin|headers|methods|credentials)$/i;

/** The renderer document's origin as Chromium sends it: its URL's, `null` for a file. */
export function rendererOrigin(target: RendererTarget): string {
  return target.kind === "url" ? new URL(target.value).origin : "null";
}

/**
 * Another machine of the mesh admits, for CORS, only pages its paired
 * machines serve (`https://host:port`): this app's renderer (`null` when
 * packaged, a loopback dev server otherwise) is none of them. For a pinned
 * machine's answers only, main grants the renderer read access, as that
 * machine would grant a page it served: no credentials, the token header,
 * the API's methods. Every other answer is untouched.
 */
export function withPeerCors(
  headers: ResponseHeaders,
  origin: string,
  isPeer: boolean,
): ResponseHeaders {
  if (!isPeer) return headers;
  const granted: ResponseHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!CORS_HEADER.test(key)) granted[key] = value;
  }
  granted["Access-Control-Allow-Origin"] = [origin];
  granted["Access-Control-Allow-Headers"] = [ALLOW_HEADERS];
  granted["Access-Control-Allow-Methods"] = [ALLOW_METHODS];
  return granted;
}

/** What the renderer's code can open (fetch, XHR, sockets, beacons), as Electron names it. */
const CONNECT_TYPES: ReadonlySet<string> = new Set(["xhr", "webSocket", "ping", "other"]);

/**
 * The renderer's CSP lets it connect to any https/wss origin, because the
 * machines of the mesh are known only at runtime. Main narrows that back: a
 * TLS connection from the app window goes only to a pinned machine.
 */
export function blocksUnpinnedConnection(
  url: string,
  resourceType: string,
  isPeer: (url: string) => boolean,
): boolean {
  if (!CONNECT_TYPES.has(resourceType)) return false;
  if (!url.startsWith("https:") && !url.startsWith("wss:")) return false;
  return !isPeer(url);
}
