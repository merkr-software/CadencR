import { describe, expect, it, vi } from "vitest";
import { CadencrError } from "./errors.js";
import { connected, flush } from "./test-utils.js";
import { createTabContext } from "./testing/index.js";

describe("requests", () => {
  it("correlates concurrent responses by id", async () => {
    const { host, client } = await connected();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    host.handle("storage.get", async ({ key }) => {
      if (key === "slow") await gate;
      return key;
    });
    const slow = client.storage.get("slow");
    const fast = client.storage.get("fast");
    await expect(fast).resolves.toBe("fast");
    release();
    await expect(slow).resolves.toBe("slow");
    client.close();
    host.close();
  });

  it("runs one key's storage writes in call order, other keys alongside", async () => {
    const { host, client } = await connected();
    const sent: string[] = [];
    const answers = new Map<string, (ok: boolean) => void>();
    const answer = (label: string) =>
      new Promise<null>((resolve, reject) => {
        sent.push(label);
        answers.set(label, (ok) => (ok ? resolve(null) : reject(new Error(label))));
      });
    host.handle("storage.set", ({ key, value }) => answer(`${key}=${String(value)}`));
    host.handle("storage.delete", ({ key }) => answer(`${key} deleted`));
    const first = client.storage.set("a", 1);
    const second = client.storage.set("a", 2);
    const removed = client.storage.delete("a");
    const other = client.storage.set("b", 1);
    await flush();
    expect(sent).toEqual(["a=1", "b=1"]);
    answers.get("a=1")?.(false);
    await expect(first).rejects.toThrow();
    await flush();
    // A failed write does not hold back the next one.
    expect(sent).toEqual(["a=1", "b=1", "a=2"]);
    answers.get("a=2")?.(true);
    await expect(second).resolves.toBeUndefined();
    await flush();
    expect(sent.at(-1)).toBe("a deleted");
    answers.get("a deleted")?.(true);
    answers.get("b=1")?.(true);
    await expect(removed).resolves.toBeUndefined();
    await expect(other).resolves.toBeUndefined();
    client.close();
    host.close();
  });

  it("saves a queued storage write as it was when set was called", async () => {
    const { host, client } = await connected();
    const saved: unknown[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    host.handle("storage.set", async ({ value }) => {
      saved.push(value);
      if (saved.length === 1) await gate;
      return null;
    });
    const first = client.storage.set("prefs", { theme: "dark" });
    const prefs = { theme: "light" };
    const second = client.storage.set("prefs", prefs);
    prefs.theme = "changed later";
    release();
    await Promise.all([first, second]);
    expect(saved).toEqual([{ theme: "dark" }, { theme: "light" }]);
    await expect(client.storage.set("prefs", { run: () => 1 } as never)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    client.close();
    host.close();
  });

  it("times out one request without breaking the connection", async () => {
    const { host, client } = await connected({}, { requestTimeoutMs: 30 });
    host.handle("config.get", () => new Promise(() => {}));
    await expect(client.config.get()).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(client.storage.list()).resolves.toEqual([]);
    client.close();
    host.close();
  });

  it("surfaces host errors as CadencrError", async () => {
    const { host, client } = await connected();
    await expect(client.net.fetch("https://example.com")).rejects.toMatchObject({
      name: "CadencrError",
      code: "PLUGIN_NETWORK_DENIED",
    });
    client.close();
    host.close();
  });

  it("round-trips storage, state, config and ui", async () => {
    const { host, client } = await connected({ config: { group: "directory" } });
    await client.storage.set("a", { n: 1 });
    await expect(client.storage.get("a")).resolves.toEqual({ n: 1 });
    await expect(client.storage.get("missing")).resolves.toBeNull();
    await expect(client.storage.list()).resolves.toEqual(["a"]);
    await client.storage.delete("a");
    await expect(client.storage.list()).resolves.toEqual([]);
    await expect(client.state.get()).resolves.toBeNull();
    await client.state.set({ tab: 2 });
    await expect(client.state.get()).resolves.toEqual({ tab: 2 });
    await expect(client.config.get()).resolves.toEqual({ group: "directory" });
    await client.ui.toast({ title: "Saved", variant: "success" });
    await client.ui.setBadge("3");
    expect(host.badge).toBe("3");
    await expect(client.ui.setBadge("12345")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const failed = { icon: "x", text: "2", tone: "error", tooltip: "2 jobs failed" } as const;
    await client.ui.setIndicators([failed, { icon: "clock" }]);
    expect(host.indicators).toEqual([failed, { icon: "clock" }]);
    for (const refused of [
      [failed, { icon: "x", text: "12345" }],
      [{ icon: "x", tooltip: "x".repeat(201) }],
      [failed, failed, failed, failed],
    ] as const) {
      await expect(client.ui.setIndicators(refused)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await client.ui.setIndicators([]);
    expect(host.indicators).toEqual([]);
    await expect(client.ui.openExternal("http://x.test")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await client.ui.openExternal("https://x.test");
    expect(host.requests.map((r) => r.method)).toContain("ui.openExternal");
    client.close();
    host.close();
  });

  it("sends one list of indicators at a time, and only the last one asked for", async () => {
    const { host, client } = await connected();
    const received: unknown[] = [];
    const answers: (() => void)[] = [];
    host.handle("ui.setIndicators", async ({ indicators }) => {
      received.push(indicators);
      await new Promise<void>((resolve) => answers.push(resolve));
      return null;
    });
    const indicator = { icon: "x" as const, text: "1" };
    const first = client.ui.setIndicators([indicator]);
    indicator.text = "9";
    const second = client.ui.setIndicators([{ icon: "x", text: "2" }]);
    const last = client.ui.setIndicators([]);
    await flush();
    expect(received).toEqual([[{ icon: "x", text: "1" }]]);

    answers[0]!();
    await first;
    await flush();
    expect(received).toEqual([[{ icon: "x", text: "1" }], []]);
    answers[1]!();
    await Promise.all([second, last]);

    const again = client.ui.setIndicators([{ icon: "clock" }]);
    await flush();
    answers[2]!();
    await again;
    expect(received).toHaveLength(3);
    client.close();
    host.close();
  });

  it("goes on after a list the host refused", async () => {
    const { host, client } = await connected();
    let refuses = true;
    host.handle("ui.setIndicators", async () => {
      if (!refuses) return null;
      refuses = false;
      throw new CadencrError("INTERNAL", "disk full");
    });
    const refused = client.ui.setIndicators([{ icon: "x" }]);
    const next = client.ui.setIndicators([{ icon: "clock" }]);
    await expect(refused).rejects.toMatchObject({ code: "INTERNAL" });
    await expect(next).resolves.toBeUndefined();
    client.close();
    host.close();
  });

  it("refuses a page's indicators: a page has no conversation", async () => {
    const { host, client } = await connected({
      surface: { kind: "page", instanceId: "page:tickets" },
    });
    await expect(client.ui.setIndicators([{ icon: "x" }])).rejects.toMatchObject({
      code: "CAPABILITY_DENIED",
    });
    client.close();
    host.close();
  });

  it("encodes net.fetch bodies as ArrayBuffer", async () => {
    const { host, client } = await connected();
    host.handle("net.fetch", ({ body }) => ({
      status: 201,
      headers: { "X-Echo": "1" },
      body: body ?? new ArrayBuffer(0),
    }));
    const response = await client.net.fetch("https://api.test/x", { method: "POST", body: "hi" });
    expect(response.status).toBe(201);
    expect(response.headers["x-echo"]).toBe("1");
    await expect(response.text()).resolves.toBe("hi");
    client.close();
    host.close();
  });
});

describe("events", () => {
  it("tracks context and visibility changes", async () => {
    const { host, client } = await connected();
    const contexts: number[] = [];
    const visibility: boolean[] = [];
    client.onContextChange((context) => contexts.push(context.feature.id));
    client.onVisibilityChange((visible) => visibility.push(visible));
    const next = createTabContext({
      feature: { ...host.context.feature, id: 42 },
    });
    host.setContext(next);
    host.setVisible(false);
    await flush();
    expect(contexts).toEqual([42]);
    expect(client.context.feature.id).toBe(42);
    expect(visibility).toEqual([false]);
    expect(client.visible).toBe(false);
    client.close();
    host.close();
  });

  it("delivers manifest shortcuts and lists the active ones", async () => {
    const { host, client } = await connected({ shortcuts: ["refresh"] });
    const pressed: string[] = [];
    client.onShortcut((id) => pressed.push(id));
    host.pressShortcut("refresh");
    await flush();
    expect(pressed).toEqual(["refresh"]);
    expect(client.shortcuts).toEqual(["refresh"]);
    client.close();
    host.close();
  });

  it("ignores events from a newer host", async () => {
    const { host, client } = await connected();
    const errors: unknown[] = [];
    client.onError((error) => errors.push(error));
    (host.emit as (event: string, payload: object) => void)("made.up", {});
    await flush();
    expect(errors).toEqual([]);
    client.close();
    host.close();
  });

  it("starts hidden when the host says so in the handshake", async () => {
    const { host, client } = await connected({ visible: false });
    expect(client.visible).toBe(false);
    client.close();
    host.close();
  });
});

describe("theme option", () => {
  it("does not touch the document outside a browser", async () => {
    const spy = vi.fn();
    const { host, client } = await connected();
    client.onThemeChange(spy);
    host.setTheme({ ...host.theme, id: "cadencr-light", appearance: "light" });
    await flush();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ id: "cadencr-light" }));
    expect(client.theme.appearance).toBe("light");
    client.close();
    host.close();
  });
});

describe("editor surfaces", () => {
  it("exposes identity, focus and appearance from the handshake and updates", async () => {
    const surface = { kind: "editor" as const, instanceId: "10:editor:demo" };
    const appearance = { fontFamily: "JetBrains Mono", fontSize: 14 };
    const { host, client } = await connected({
      surface,
      focused: true,
      editorAppearance: appearance,
    });
    expect(client.surface).toEqual(surface);
    expect(client.focused).toBe(true);
    expect(client.editorAppearance).toEqual(appearance);
    const focus = vi.fn();
    const changed = vi.fn();
    client.onFocusChange(focus);
    client.onEditorAppearanceChange(changed);
    host.emit("focus.changed", { focused: false });
    host.emit("editor.appearance.changed", { appearance: { ...appearance, fontSize: 18 } });
    await flush();
    expect(client.focused).toBe(false);
    expect(focus).toHaveBeenCalledWith(false);
    expect(client.editorAppearance?.fontSize).toBe(18);
    expect(changed).toHaveBeenCalledWith({ ...appearance, fontSize: 18 });
    host.emit("focus.changed", { focused: true });
    await flush();
    host.disconnect();
    await vi.waitFor(() => expect(client.focused).toBe(false));
    client.close();
    host.close();
  });

  it("falls back to a tab identity with an older host", async () => {
    const { host, client } = await connected();
    expect(client.surface).toEqual({ kind: "tab", instanceId: client.instanceId });
    expect(client.focused).toBe(false);
    expect(client.editorAppearance).toBeNull();
    client.close();
    host.close();
  });
});

describe("a page", () => {
  it("has no context, prepares conversations and hears its settings change", async () => {
    const surface = { kind: "page", instanceId: "page:tickets" } as const;
    const { host, client } = await connected({ surface, config: { site: "a" } });
    expect(client.surface).toEqual(surface);
    expect(() => client.context).toThrow("no context");
    const changed = vi.fn();
    client.onConfigChange(changed);
    host.setConfig({ site: "b" });
    await flush();
    expect(changed).toHaveBeenCalledOnce();
    await expect(client.config.get()).resolves.toEqual({ site: "b" });
    const ticket = { key: "ABC-1", title: "Crash", url: "https://jira.test/ABC-1" };
    await client.conversations.prepare({ projectId: 1, draft: "Fix it", ticket });
    expect(host.prepared).toEqual([{ projectId: 1, draft: "Fix it", ticket }]);
    await expect(
      client.conversations.prepare({ projectId: 1, ticket: { ...ticket, url: "file:///x" } }),
    ).rejects.toThrow("https:");
    await client.conversations.open(7);
    expect(host.opened).toEqual([7]);
    client.close();
    host.close();
  });

  it("is the only surface that prepares a conversation", async () => {
    const { host, client } = await connected();
    await expect(client.conversations.prepare({ projectId: 1 })).rejects.toMatchObject({
      code: "CAPABILITY_DENIED",
    });
    client.close();
    host.close();
  });
});
