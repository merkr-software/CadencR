import { CadencrError } from "./errors.js";
import { MAX_INDICATORS, type JsonValue, type TabIndicator, type ToastParams } from "./protocol.js";
import type { Requester } from "./requester.js";
import { createApiResponse, type ApiResponse } from "./response.js";

/** The plugin's own key/value store, per project (≤ 256 KiB per value). */
export interface CadencrStorage {
  /** `null` when the key is missing. */
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | null>;
  set(key: string, value: JsonValue): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<string[]>;
}

/** Per-instance state held in host memory (≤ 1 MiB). Survives the guest view
 *  being destroyed and recreated, not an app restart. */
export interface CadencrState {
  get<T extends JsonValue = JsonValue>(): Promise<T | null>;
  set(value: JsonValue): Promise<void>;
}

export interface CadencrConfig {
  /** Non-secret configuration: project values over global over defaults. */
  get(): Promise<Record<string, unknown>>;
}

export interface NetFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | ArrayBufferView;
  timeoutMs?: number;
}

export interface CadencrNet {
  /** Fetch from an origin listed in the manifest's `network.allowed_origins`,
   *  relayed by the service. `{{secret:<key>}}` in header values is replaced
   *  server-side. Non-2xx statuses resolve. */
  fetch(url: string, init?: NetFetchInit): Promise<ApiResponse>;
}

export interface CadencrUi {
  toast(toast: ToastParams): Promise<void>;
  /** Opens an `https:` URL in the user's browser after a host confirmation. */
  openExternal(url: string): Promise<void>;
  /** Up to 4 characters on the tab trigger or the page's sidebar entry; `null` clears it.
   *  It goes with the view: use `setIndicators` for what should stay in the sidebar. */
  setBadge(text: string | null): Promise<void>;
  /** Shows up to 3 indicators on the tab's button, replacing the last ones; `[]` clears
   *  them. Put the most important first: it also shows on the conversation's sidebar
   *  row. Cadencr keeps them after the view is gone, until the tab is closed or the
   *  plugin turned off. Of the calls made while one is on its way, only the last is
   *  sent. Tabs only. An older host does not know the call and rejects it: check
   *  `capabilities.isSupported("ui.setIndicators")` first. */
  setIndicators(indicators: readonly TabIndicator[]): Promise<void>;
  /** Shows the page's settings form (its `configuration`). Pages only. */
  openSettings(): Promise<void>;
}

/** The service relay times out at 30 s; leave room for the hop through the host. */
const NET_FETCH_TIMEOUT_MS = 35_000;

function toArrayBuffer(body: NetFetchInit["body"]): ArrayBuffer | undefined {
  if (body === undefined) return undefined;
  if (typeof body === "string") return new TextEncoder().encode(body).buffer as ArrayBuffer;
  if (body instanceof ArrayBuffer) return body;
  const view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  return view.slice().buffer as ArrayBuffer;
}

/**
 * Runs the writes to one key one after another, in call order. The host relays
 * each write as its own request: two in flight at once could reach storage in
 * either order, leaving the older value stored. Each caller still gets its
 * own write's outcome; the chain only waits for the previous one to settle.
 */
function oneWriteAtATimePerKey(): (key: string, write: () => Promise<void>) => Promise<void> {
  const last = new Map<string, Promise<void>>();
  return (key, write) => {
    const previous = last.get(key);
    const run = previous ? previous.then(write) : write();
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    last.set(key, settled);
    void settled.then(() => {
      if (last.get(key) === settled) last.delete(key);
    });
    return run;
  };
}

export function createStorage(send: Requester): CadencrStorage {
  const write = oneWriteAtATimePerKey();
  return {
    get: async <T extends JsonValue>(key: string) =>
      ((await send("storage.get", { key })) ?? null) as T | null,
    set: (key, value) => {
      // Copied now: a queued write saves the value as it was when `set` was
      // called, not as the caller changed it while the write waited.
      let copy: JsonValue;
      try {
        copy = structuredClone(value);
      } catch (error) {
        return Promise.reject(
          new CadencrError("BAD_REQUEST", `storage.set params cannot be sent: ${String(error)}`, {
            cause: error,
          }),
        );
      }
      return write(key, async () => {
        await send("storage.set", { key, value: copy });
      });
    },
    delete: (key) =>
      write(key, async () => {
        await send("storage.delete", { key });
      }),
    list: () => send("storage.list", {}),
  };
}

export function createState(send: Requester): CadencrState {
  return {
    get: async <T extends JsonValue>() => ((await send("state.get", {})) ?? null) as T | null,
    set: async (value) => {
      await send("state.set", { value });
    },
  };
}

export function createConfig(send: Requester): CadencrConfig {
  return { get: () => send("config.get", {}) };
}

export function createNet(send: Requester): CadencrNet {
  return {
    async fetch(url, init = {}) {
      const result = await send(
        "net.fetch",
        {
          url,
          method: init.method,
          headers: init.headers,
          body: toArrayBuffer(init.body),
        },
        init.timeoutMs ?? NET_FETCH_TIMEOUT_MS,
      );
      return createApiResponse(result);
    },
  };
}

const MAX_BADGE_CHARS = 4;
const MAX_TOOLTIP_CHARS = 200;

function checkLength(what: string, text: string | null | undefined, max: number): void {
  if (text != null && [...text].length > max) {
    throw new CadencrError("BAD_REQUEST", `${what} holds at most ${max} characters`);
  }
}

/**
 * Sends one value at a time: two in flight at once could reach the service in
 * either order. Of those asked for meanwhile only the last one goes, and every
 * caller it stands for gets its outcome.
 */
function onlyTheLast<T>(send: (value: T) => Promise<void>): (value: T) => Promise<void> {
  let sending: Promise<void> | null = null;
  let next: { value: T; sent: Promise<void> } | null = null;
  const start = (value: T): Promise<void> => {
    const sent = send(value);
    const settled = sent.then(
      () => undefined,
      () => undefined,
    );
    sending = settled;
    void settled.then(() => {
      if (sending === settled) sending = null;
    });
    return sent;
  };
  return (value) => {
    if (next) {
      next.value = value;
      return next.sent;
    }
    if (!sending) return start(value);
    const waiting = { value, sent: sending };
    waiting.sent = sending.then(() => {
      next = null;
      return start(waiting.value);
    });
    next = waiting;
    return waiting.sent;
  };
}

export function createUi(send: Requester): CadencrUi {
  const show = onlyTheLast(async (indicators: TabIndicator[]) => {
    await send("ui.setIndicators", { indicators });
  });
  return {
    toast: async (toast) => {
      await send("ui.toast", toast);
    },
    openExternal: async (url) => {
      if (!/^https:\/\//i.test(url)) {
        throw new CadencrError("BAD_REQUEST", "ui.openExternal only opens https: URLs");
      }
      await send("ui.openExternal", { url });
    },
    setBadge: async (text) => {
      checkLength("A tab badge", text, MAX_BADGE_CHARS);
      await send("ui.setBadge", { text });
    },
    setIndicators: async (indicators) => {
      if (indicators.length > MAX_INDICATORS) {
        throw new CadencrError("BAD_REQUEST", `A tab shows at most ${MAX_INDICATORS} indicators`);
      }
      for (const { text, tooltip } of indicators) {
        checkLength("An indicator's text", text, MAX_BADGE_CHARS);
        checkLength("An indicator's tooltip", tooltip, MAX_TOOLTIP_CHARS);
      }
      await show(indicators.map((indicator) => ({ ...indicator })));
    },
    openSettings: async () => {
      await send("ui.openSettings", {});
    },
  };
}
