import type { WebContents } from "electron";
import { z } from "zod";

/** Larger scripts and source maps are left unread. */
const MAX_TEXT_LENGTH = 16 * 1024 * 1024;
/** All that one selection reads: a page can load any number of scripts. */
const MAX_TOTAL_LENGTH = 128 * 1024 * 1024;
const MAX_SCRIPTS = 50_000;
/** The versions of one script that are looked at, newest first. */
const MAX_VERSIONS = 20;
const MAP_TIMEOUT_MS = 3000;
/** Isolated from the page's own scripts, which cannot replace its `fetch`. */
export const SOURCE_WORLD_ID = 4101;

export interface LoadedScript {
  id: string;
  url: string;
  /** In characters. */
  length: number;
}

/** The scripts a page is running, as the page received them. */
export interface LoadedScripts {
  /** Newest first: a hot update can keep the address of what it replaces. */
  byUrl(url: string): LoadedScript[];
  /** Newest first: a hot update loads the same file again. */
  byFileName(name: string): LoadedScript[];
  text(script: LoadedScript): Promise<string | null>;
  /** A map kept in its own file, with when the page loaded the script (epoch ms). */
  externalMap(
    script: LoadedScript,
    mapUrl: string,
  ): Promise<{ text: string; loadedAt: number } | null>;
}

const parsedScriptSchema = z.object({
  scriptId: z.string(),
  url: z.string(),
  length: z.number().default(0),
});
const scriptSourceSchema = z.object({ scriptSource: z.string() });
const externalMapSchema = z.object({
  text: z.string().max(MAX_TEXT_LENGTH),
  loadedAt: z.number(),
});

/** `App.tsx` for `http://localhost:5173/src/App.tsx?t=17`. */
export function scriptFileName(url: string): string {
  const path = url.replace(/[?#].*$/s, "");
  const name = path.slice(path.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name; // a stray `%`: the name as it is written
  }
}

/** Runs with the page's own rights: its origin, its cookies, no redirect. */
function externalMapScript(mapUrl: string, scriptUrl: string): string {
  return `(async () => {
    const response = await fetch(${JSON.stringify(mapUrl)}, { redirect: "error", signal: AbortSignal.timeout(${MAP_TIMEOUT_MS}) });
    if (!response.ok || !response.body) return null;
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > ${MAX_TEXT_LENGTH}) { await reader.cancel(); return null; }
    }
    const entry = performance.getEntriesByName(${JSON.stringify(scriptUrl)})[0];
    return { text: text + decoder.decode(), loadedAt: performance.timeOrigin + (entry ? entry.startTime : 0) };
  })()`;
}

const shared = new WeakMap<WebContents, DebuggerScripts>();

/**
 * Reads scripts through the debugger protocol, so the text is exactly what the
 * page runs even when the file has changed since, and reading it requests
 * nothing. Only a map in a separate file is fetched, by the page itself and
 * from its own origin: the page gains no address it could not already reach.
 *
 * A tab has one debugger session, so its selections share one instance: the
 * last to leave turns the debugger off.
 */
export class DebuggerScripts implements LoadedScripts {
  private readonly scripts: LoadedScript[] = [];
  private readonly texts = new Map<string, Promise<string | null>>();
  private enabled: Promise<void> | null = null;
  private users = 0;
  private unread = MAX_TOTAL_LENGTH;

  private constructor(private readonly contents: WebContents) {}

  static of(contents: WebContents): DebuggerScripts {
    const scripts = shared.get(contents) ?? new DebuggerScripts(contents);
    shared.set(contents, scripts);
    return scripts;
  }

  /**
   * Lists the page's scripts, and keeps listing those a hot update adds. Each
   * call needs its own `stop`, even when it fails.
   */
  start(): Promise<void> {
    this.users++;
    this.enabled ??= this.enable();
    return this.enabled;
  }

  async stop(): Promise<void> {
    if (--this.users > 0) return;
    this.enabled = null;
    this.contents.debugger.off("message", this.onMessage);
    this.scripts.length = 0;
    this.texts.clear();
    this.unread = MAX_TOTAL_LENGTH;
    if (this.contents.isDestroyed() || !this.contents.debugger.isAttached()) return;
    await this.contents.debugger.sendCommand("Debugger.disable");
  }

  byUrl(url: string): LoadedScript[] {
    return this.newest((script) => script.url === url);
  }

  byFileName(name: string): LoadedScript[] {
    return this.newest((script) => scriptFileName(script.url) === name);
  }

  private newest(wanted: (script: LoadedScript) => boolean): LoadedScript[] {
    return this.scripts.filter(wanted).slice(-MAX_VERSIONS).reverse();
  }

  text(script: LoadedScript): Promise<string | null> {
    let text = this.texts.get(script.id);
    if (!text) {
      text = this.readText(script);
      this.texts.set(script.id, text);
    }
    return text;
  }

  async externalMap(
    script: LoadedScript,
    mapUrl: string,
  ): Promise<{ text: string; loadedAt: number } | null> {
    const page = URL.parse(this.contents.getURL());
    const url = page && URL.parse(mapUrl, /^https?:/.test(script.url) ? script.url : page.href);
    if (!page || !url || url.origin !== page.origin || !/^https?:$/.test(url.protocol)) return null;
    const result: unknown = await this.contents.executeJavaScriptInIsolatedWorld(SOURCE_WORLD_ID, [
      { code: externalMapScript(url.href, script.url) },
    ]);
    const map = externalMapSchema.safeParse(result).data;
    return map && this.spend(map.text.length) ? map : null;
  }

  private async enable(): Promise<void> {
    const { debugger: client } = this.contents;
    if (!client.isAttached()) client.attach("1.3");
    client.on("message", this.onMessage);
    // Sent together: a `debugger` statement must not stop the page meanwhile.
    await Promise.all([
      client.sendCommand("Debugger.enable"),
      client.sendCommand("Debugger.setSkipAllPauses", { skip: true }),
    ]);
  }

  private readonly onMessage = (_event: unknown, method: string, params: unknown): void => {
    if (method === "Debugger.scriptParsed") {
      const script = parsedScriptSchema.safeParse(params).data;
      if (!script?.url || this.scripts.length >= MAX_SCRIPTS) return;
      this.scripts.push({ id: script.scriptId, url: script.url, length: script.length });
    } else if (method === "Debugger.paused") {
      void this.contents.debugger.sendCommand("Debugger.resume").catch((error: unknown) => {
        console.warn("Browser page could not be resumed:", error);
      });
    }
  };

  private spend(length: number): boolean {
    if (!this.enabled || length > MAX_TEXT_LENGTH || length > this.unread) return false;
    this.unread -= length;
    return true;
  }

  private async readText(script: LoadedScript): Promise<string | null> {
    // Checked first: the whole text goes through this process.
    if (!this.spend(script.length)) return null;
    const result: unknown = await this.contents.debugger.sendCommand("Debugger.getScriptSource", {
      scriptId: script.id,
    });
    return scriptSourceSchema.safeParse(result).data?.scriptSource ?? null;
  }
}
