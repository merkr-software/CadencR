import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DebuggerScripts } from "./loaded-scripts";

const PAGE = "http://localhost:3000/dashboard";
const client = Object.assign(new EventEmitter(), {
  isAttached: vi.fn(() => true),
  attach: vi.fn(),
  sendCommand: vi.fn(async (_method: string, _params?: unknown): Promise<unknown> => ({
    scriptSource: "code",
  })),
});
const inWorld = vi.fn(
  async (_world: number, _scripts: { code: string }[]): Promise<unknown> => null,
);
const contents = {
  debugger: client,
  getURL: () => PAGE,
  isDestroyed: () => false,
  executeJavaScriptInIsolatedWorld: inWorld,
} as unknown as WebContents;
const parsed = (scriptId: string, url: string, length = 4) =>
  client.emit("message", {}, "Debugger.scriptParsed", { scriptId, url, length });

beforeEach(() => {
  client.removeAllListeners();
  client.sendCommand.mockClear();
  inWorld.mockClear();
});

describe("DebuggerScripts", () => {
  it("lists scripts as they load, the newest first, without ever pausing the page", async () => {
    const scripts = DebuggerScripts.of(contents);
    await scripts.start();
    expect(client.sendCommand.mock.calls).toContainEqual([
      "Debugger.setSkipAllPauses",
      { skip: true },
    ]);
    parsed("1", `${PAGE}/App.tsx`);
    parsed("2", `${PAGE}/App.tsx?t=17`);
    parsed("3", "");
    expect(scripts.byFileName("App.tsx").map(({ id }) => id)).toEqual(["2", "1"]);
    client.emit("message", {}, "Debugger.paused", {});
    expect(client.sendCommand).toHaveBeenCalledWith("Debugger.resume");
    await scripts.stop();
  });

  it("reads a script once, and lets go of the debugger at the end", async () => {
    const scripts = DebuggerScripts.of(contents);
    await scripts.start();
    parsed("1", `${PAGE}/a.js`);
    const [script] = scripts.byFileName("a.js");
    await scripts.text(script);
    expect(await scripts.text(script)).toBe("code");
    const reads = client.sendCommand.mock.calls.filter(([m]) => m === "Debugger.getScriptSource");
    expect(reads).toHaveLength(1);
    await scripts.stop();
    expect(client.sendCommand).toHaveBeenLastCalledWith("Debugger.disable");
    expect(client.listenerCount("message")).toBe(0);
    expect(scripts.byUrl(`${PAGE}/a.js`)).toEqual([]);
  });

  it("keeps every version of a script whose address a hot update reuses", async () => {
    const scripts = DebuggerScripts.of(contents);
    await scripts.start();
    parsed("1", "webpack-internal:///./page.tsx");
    parsed("2", "webpack-internal:///./page.tsx");
    expect(scripts.byUrl("webpack-internal:///./page.tsx").map(({ id }) => id)).toEqual(["2", "1"]);
    await scripts.stop();
  });

  it("stays on until the last selection of the tab ends", async () => {
    const [one, two] = [DebuggerScripts.of(contents), DebuggerScripts.of(contents)];
    await Promise.all([one.start(), two.start()]);
    parsed("1", `${PAGE}/a.js`);
    await one.stop();
    expect(client.sendCommand).not.toHaveBeenCalledWith("Debugger.disable");
    expect(two.byUrl(`${PAGE}/a.js`)).toHaveLength(1);
    await two.stop();
    expect(client.sendCommand).toHaveBeenLastCalledWith("Debugger.disable");
  });

  it("asks for a map only at the page's own origin", async () => {
    const scripts = DebuggerScripts.of(contents);
    await scripts.start();
    const script = { id: "1", url: "http://localhost:3000/_next/app.js", length: 1 };
    for (const url of [
      "http://localhost:3001/a.map",
      "https://localhost:3000/a.map",
      "//evil.test/a.map",
      "http://169.254.169.254/latest",
      "file:///etc/passwd",
      "blob:http://localhost:3000/x",
      "http://",
    ]) {
      expect(await scripts.externalMap(script, url)).toBeNull();
    }
    expect(
      await scripts.externalMap({ id: "2", url: "https://cdn.test/a.js", length: 1 }, "a.map"),
    ).toBeNull();
    expect(inWorld).not.toHaveBeenCalled();

    inWorld.mockResolvedValueOnce({ text: "{}", loadedAt: 5 });
    expect(await scripts.externalMap(script, "app.js.map")).toEqual({ text: "{}", loadedAt: 5 });
    const [{ code }] = inWorld.mock.calls[0][1];
    expect(code).toContain('fetch("http://localhost:3000/_next/app.js.map", { redirect: "error"');
    inWorld.mockResolvedValueOnce({ text: 5 });
    expect(await scripts.externalMap(script, "app.js.map")).toBeNull();
    await scripts.stop();
  });

  it("bounds what a page can make it read, before reading it", async () => {
    const scripts = DebuggerScripts.of(contents);
    await scripts.start();
    const reads = () =>
      client.sendCommand.mock.calls.filter(([m]) => m === "Debugger.getScriptSource").length;
    const mega = 1024 * 1024;
    parsed("big", `${PAGE}/big.js`, 17 * mega);
    expect(await scripts.text(scripts.byFileName("big.js")[0])).toBeNull();
    expect(reads()).toBe(0);

    for (let i = 0; i < 50; i++) parsed(`${i}`, `${PAGE}/same.js`, 15 * mega);
    const versions = scripts.byUrl(`${PAGE}/same.js`);
    expect(versions.map(({ id }) => id).slice(0, 2)).toEqual(["49", "48"]);
    expect(versions).toHaveLength(20);
    for (const version of versions) await scripts.text(version);
    expect(reads()).toBe(8); // 128 MB in all
    await scripts.stop();
    expect(await scripts.text({ id: "late", url: `${PAGE}/late.js`, length: 1 })).toBeNull();
  });
});
