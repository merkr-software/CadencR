import { setImmediate } from "node:timers/promises";
import type { HttpRequestEvent } from "@mswjs/interceptors";
import type { SetupServer } from "msw/node";
import { developmentApiBaseUrl } from "@/api/runtime-origin";

// Resolve this before test mocks run, without initializing the Axios client.
export const API_BASE_URL = developmentApiBaseUrl();

const fallbacks = new Map<string, number>();

// Share the actual handler so both paths match the same URLs and return the
// same headers, status and payload. Node loads MSW on the first HTTP request.
export function apiFallback({ http, HttpResponse }: typeof import("msw")) {
  return http.all(`${API_BASE_URL}/*`, ({ request }) => {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) {
      const route = `${request.method} ${pathname}`;
      fallbacks.set(route, (fallbacks.get(route) ?? 0) + 1);
    }
    return HttpResponse.json({}, { status: 200 });
  });
}

// Keep the empty response until teardown so an unawaited request cannot hit
// localhost or cause an unhandled rejection. Fail once with every missing route.
export function assertNoApiFallbacks() {
  if (!fallbacks.size) return;
  const summary = Array.from(fallbacks, ([route, count]) => `  ${count} × ${route}`);
  fallbacks.clear();
  throw new Error(`[MSW] API requests without an explicit handler:\n${summary.join("\n")}`);
}

const usesNodeSockets = typeof window === "undefined" || "happyDOM" in window;
let fallback: ReturnType<typeof apiFallback> | undefined;
let server: SetupServer | undefined;
let stopInterceptors: (() => void) | undefined;
const pending = new Set<Promise<void>>();

type ApiRequest = {
  request: Request;
  controller: Pick<HttpRequestEvent["controller"], "respondWith">;
};

async function respondToRequest({ request, controller }: ApiRequest) {
  const msw = await import("msw");
  // Keep the original interceptors alive for clients that captured fetch
  // before a dynamic import of msw-server. Use its current HTTP handlers.
  const handlers = server
    ? server.listHandlers().filter((handler) => handler instanceof msw.RequestHandler)
    : [(fallback ??= apiFallback(msw))];
  const response = await msw.getResponse(handlers, request);
  if (response) controller.respondWith(response);
}

async function handleRequest(event: ApiRequest) {
  const response = respondToRequest(event);
  pending.add(response);
  try {
    await response;
  } finally {
    pending.delete(response);
  }
}

function listen(msw: SetupServer) {
  msw.listen({ onUnhandledFrame: "bypass" });
  // MSW makes WebSocket read-only. WebSocket tests install their own mock.
  Object.defineProperty(globalThis, "WebSocket", { writable: true, configurable: true });
}

// DOM setup always imports msw-server. Node suites can opt in the same way,
// including via an asynchronous import after the test has started.
export function registerMswServer(msw: SetupServer) {
  server = msw;
}

export async function startApiNetwork() {
  if (server) return listen(server);

  // Intercept fetch at the Web API boundary. The Node preset waits for a
  // socket, which can arrive after teardown for an unawaited fetch. Keep
  // ClientRequest interception for node:http, node:https and Axios.
  const [{ ClientRequestInterceptor }, { FetchInterceptor }] = await Promise.all([
    import("@mswjs/interceptors/ClientRequest"),
    import("@mswjs/interceptors/fetch/web"),
  ]);
  const clientRequest = new ClientRequestInterceptor();
  const fetch = new FetchInterceptor();
  clientRequest.on("request", handleRequest);
  fetch.on("request", handleRequest);
  clientRequest.apply();
  fetch.apply();
  stopInterceptors = () => {
    fetch.dispose();
    clientRequest.dispose();
  };
}

export function resetApiHandlers() {
  server?.resetHandlers();
}

export async function stopApiNetwork() {
  // Node fetch, ClientRequest and happy-dom XHR can still have socket work
  // queued when the test ends. Keep interception live through that turn and
  // finish resolving any lazy fallbacks before reporting them.
  try {
    if (usesNodeSockets) await setImmediate();
    while (pending.size) {
      await Promise.all(pending);
      await setImmediate();
    }
  } finally {
    if (stopInterceptors) {
      stopInterceptors();
      stopInterceptors = undefined;
    } else {
      server?.close();
    }
    assertNoApiFallbacks();
  }
}
