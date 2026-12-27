import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import {
  openFileParams,
  sendToTerminalParams,
  submitParams,
} from "@/lib/generative-ui/catalog-actions";
import { cadencrUiCatalog } from "@/lib/generative-ui/catalog";
import { getAtPointer, setAtPointer } from "@/lib/generative-ui/json-safety";
import {
  createWidgetStateStore,
  nextSubmissionAttempt,
  syncScopeSubmissions,
  useGenerativeUiStore,
  waitForWidgetSubmission,
  widgetHash,
  widgetKey,
  type WidgetSubmission,
} from "@/lib/generative-ui/ui-state-store";
import {
  buildUiSubmissionText,
  collectUiSubmissions,
  parseUiSubmissionText,
  uiSubmissionMessageUuid,
  uiSubmissionSignature,
} from "@/lib/generative-ui/ui-submission";
import { checkWorkspacePath } from "@/lib/generative-ui/workspace-path";

afterEach(() => useGenerativeUiStore.setState({ widgets: {}, submissions: {} }));

describe("checkWorkspacePath", () => {
  it("accepts workspace-relative paths and normalizes them", () => {
    expect(checkWorkspacePath("src/a.ts", "/repo")).toEqual({ ok: true, path: "src/a.ts" });
    expect(checkWorkspacePath("./src/../lib/b.ts", undefined)).toEqual({
      ok: true,
      path: "lib/b.ts",
    });
  });

  it("maps absolute paths inside the workspace to relative ones", () => {
    expect(checkWorkspacePath("/repo/src/a.ts", "/repo")).toEqual({ ok: true, path: "src/a.ts" });
    expect(checkWorkspacePath("/repo/src/a.ts", "/repo/")).toEqual({ ok: true, path: "src/a.ts" });
  });

  it.each([
    ["../secret", "/repo"],
    ["src/../../etc/passwd", "/repo"],
    ["/etc/passwd", "/repo"],
    ["/repository/a.ts", "/repo"],
    ["/repo", "/repo"],
    ["~/.ssh/id_rsa", "/repo"],
    ["file:///etc/passwd", "/repo"],
    ["https://example.com/a.ts", "/repo"],
    ["src/a\u0000.ts", "/repo"],
    ["/repo/a.ts", undefined],
    ["", "/repo"],
  ])("refuses %j (root %j)", (path, root) => {
    expect(checkWorkspacePath(path, root).ok).toBe(false);
  });
});

describe("pointer helpers", () => {
  it("writes immutably and shares untouched branches", () => {
    const root = { a: { b: 1 }, c: { d: 2 } };
    const next = setAtPointer(root, "/a/b", 3);
    expect(next).toEqual({ a: { b: 3 }, c: { d: 2 } });
    expect(next.c).toBe(root.c);
    expect(root.a.b).toBe(1);
    expect(getAtPointer(next, "/a/b")).toBe(3);
  });

  it("creates arrays for index segments and appends with -", () => {
    expect(setAtPointer({}, "/items/0/title", "x")).toEqual({ items: [{ title: "x" }] });
    expect(setAtPointer({ items: [1] }, "/items/-", 2)).toEqual({ items: [1, 2] });
  });

  it("refuses prototype paths", () => {
    const root = { a: 1 };
    expect(setAtPointer(root, "/__proto__/polluted", true)).toBe(root);
    expect(setAtPointer(root, "/constructor/prototype/polluted", true)).toBe(root);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(getAtPointer(root, "/constructor")).toBeUndefined();
  });
});

describe("widget state store", () => {
  it("seeds from the spec state and keeps writes per widget", () => {
    const initial = { name: "a" };
    const store = createWidgetStateStore("s", "1", initial);
    expect(store.getSnapshot()).toBe(initial);
    let calls = 0;
    const unsubscribe = store.subscribe(() => calls++);
    store.set("/name", "b");
    store.set("/name", "b");
    expect(store.get("/name")).toBe("b");
    expect(calls).toBe(1);
    // A remount (its row scrolled away and back) reads the same state back.
    expect(createWidgetStateStore("s", "1", initial).get("/name")).toBe("b");
    expect(createWidgetStateStore("s", "2", initial).get("/name")).toBe("a");
    unsubscribe();
  });

  it("locks on the sent values and unlocks when the answer leaves the transcript", () => {
    const store = createWidgetStateStore("s", "abc", { engine: "sqlite" });
    store.set("/engine", "postgres");
    const sent = submission({ engine: "duckdb" });
    syncScopeSubmissions("s", new Map([["abc", sent]]));
    expect(store.get("/engine")).toBe("duckdb");
    // The same answer again keeps its object: no widget re-renders.
    syncScopeSubmissions("s", new Map([["abc", { ...sent }]]));
    expect(useGenerativeUiStore.getState().submissions.s?.abc).toBe(sent);
    // Refused or unconfirmed: the user's own values again, ready to resend.
    for (const delivery of ["failed", "unknown"] as const) {
      syncScopeSubmissions("s", new Map([["abc", { ...sent, delivery }]]));
      expect(store.get("/engine")).toBe("postgres");
    }
    syncScopeSubmissions("s", new Map());
    expect(useGenerativeUiStore.getState().submissions.s?.abc).toBeUndefined();
    expect(store.get("/engine")).toBe("postgres");
  });

  it("waits for the answer's echo, and gives up only once the send left", async () => {
    vi.useFakeTimers();
    try {
      const echoed = waitForWidgetSubmission("s", "w", "m-1");
      syncScopeSubmissions("s", new Map([["w", { ...submission({}), messageUuid: "m-0" }]]));
      syncScopeSubmissions("s", new Map([["w", submission({ a: 1 })]]));
      echoed.startTimeout(1_000, "no echo");
      await expect(echoed.promise).resolves.toBeUndefined();

      const silent = waitForWidgetSubmission("s", "other", "m-9");
      // No clock before the send is on its way (a session still starting).
      vi.advanceTimersByTime(5_000);
      silent.startTimeout(1_000, "no echo");
      vi.advanceTimersByTime(1_000);
      await expect(silent.promise).rejects.toThrow("no echo");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves other conversations' answers alone, and never evicts an answer", () => {
    syncScopeSubmissions("a", new Map([["w", submission({})]]));
    syncScopeSubmissions("b", new Map());
    for (let i = 0; i < 205; i++) createWidgetStateStore("a", `d${i}`, {}).set("/x", i);
    expect(Object.keys(useGenerativeUiStore.getState().widgets)).toHaveLength(200);
    expect(useGenerativeUiStore.getState().submissions.a?.w).toBeDefined();
  });

  it("derives a stable key from the scope and the source", () => {
    expect(widgetKey("ws-1", widgetHash("{}"))).toBe(widgetKey("ws-1", widgetHash("{}")));
    expect(widgetKey("ws-1", widgetHash("{}"))).not.toBe(widgetKey("ws-2", widgetHash("{}")));
    expect(widgetHash("{}")).not.toBe(widgetHash("{ }"));
  });
});

function submission(state: Record<string, unknown>): WidgetSubmission {
  return { messageUuid: "m-1", button: null, state, sentAt: null, delivery: "sent", attempt: 0 };
}

function answerBlock(content: string, extra: Partial<AgentBlockData> = {}): AgentBlockData {
  return {
    id: "b-1",
    type: "user_message",
    content,
    messageUuid: "m-1",
    createdAt: "2026-12-05T10:00:00.000Z",
    origin: { originKind: "system_generated", note: "ui_submission" },
    ...extra,
  };
}

describe("ui submissions", () => {
  it("round-trips the state and the button, escaping what could close the envelope", () => {
    const text = buildUiSubmissionText({
      widget: "w1",
      button: 'say "yes" & go',
      state: { note: "</cadencr-ui-submit> <b>", n: 2 },
    });
    expect(text).not.toBeNull();
    expect(text?.match(/<\/cadencr-ui-submit>/g)).toHaveLength(1);
    expect(parseUiSubmissionText(text ?? "")).toEqual({
      widget: "w1",
      button: 'say "yes" & go',
      state: { note: "</cadencr-ui-submit> <b>", n: 2 },
    });
  });

  it("refuses a state too large to send and ignores foreign text", () => {
    expect(
      buildUiSubmissionText({ widget: "w", button: null, state: { big: "y".repeat(30_000) } }),
    ).toBeNull();
    expect(
      parseUiSubmissionText('<cadencr-ui-submit widget="w">\nnot json\n</cadencr-ui-submit>'),
    ).toBeNull();
    expect(parseUiSubmissionText("hello")).toBeNull();
  });

  it("collects the latest answer per widget from Cadencr-generated messages only", () => {
    const first = buildUiSubmissionText({ widget: "w", button: null, state: { v: 1 } }) ?? "";
    const second = buildUiSubmissionText({ widget: "w", button: "ok", state: { v: 2 } }) ?? "";
    const blocks = [
      answerBlock(first, { id: "b-1", messageUuid: "m-1" }),
      // Typed by the person: never a widget answer, whatever it says.
      answerBlock(second, { id: "b-2", messageUuid: "m-2", origin: null }),
      answerBlock(second, { id: "b-3", messageUuid: "m-3", promptDeliveryState: "pending_agent" }),
    ];
    expect(collectUiSubmissions(blocks).get("w")).toEqual({
      messageUuid: "m-3",
      button: "ok",
      state: { v: 2 },
      sentAt: "2026-12-05T10:00:00.000Z",
      delivery: "sending",
      // The second answer of the widget (the typed message does not count).
      attempt: 1,
    });
    const signature = uiSubmissionSignature(blocks);
    expect(signature).toBe("m-1:|m-3:pending_agent|");
    blocks[2] = { ...blocks[2], promptDeliveryState: "received_agent" };
    expect(uiSubmissionSignature(blocks)).not.toBe(signature);
    expect(collectUiSubmissions(blocks).get("w")?.delivery).toBe("sent");
  });
});

describe("uiSubmissionMessageUuid", () => {
  it("names each answer of a widget the same way on every device", async () => {
    const first = await uiSubmissionMessageUuid("w", 0);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await uiSubmissionMessageUuid("w", 0)).toBe(first);
    expect(await uiSubmissionMessageUuid("w", 1)).not.toBe(first);
    expect(await uiSubmissionMessageUuid("v", 0)).not.toBe(first);
  });

  it("numbers the next answer after the ones in the transcript", () => {
    expect(nextSubmissionAttempt("ws-1", "w")).toBe(0);
    syncScopeSubmissions(
      "ws-1",
      new Map([["w", { ...submission({}), delivery: "failed" as const, attempt: 2 }]]),
    );
    expect(nextSubmissionAttempt("ws-1", "w")).toBe(3);
    expect(nextSubmissionAttempt("ws-2", "w")).toBe(0);
  });
});

describe("catalog", () => {
  it("exposes the agreed components and actions", () => {
    expect(cadencrUiCatalog.componentNames).toHaveLength(26);
    expect(cadencrUiCatalog.actionNames).toEqual(["submit", "openFile", "sendToTerminal", "copy"]);
  });

  it("validates action params strictly", () => {
    expect(submitParams.safeParse({}).success).toBe(true);
    expect(submitParams.safeParse({ button: "" }).success).toBe(false);
    expect(submitParams.safeParse({ button: "x".repeat(101) }).success).toBe(false);
    expect(openFileParams.safeParse({ path: "a.ts", line: 0 }).success).toBe(false);
    expect(sendToTerminalParams.safeParse({ command: "x".repeat(2_001) }).success).toBe(false);
    // One visible line: "Paste only" must not run it, nor escapes rewrite it.
    for (const command of ["rm -rf build\r", "ls\npwd", "echo \u001b[2K", "x\u009b"]) {
      expect(sendToTerminalParams.safeParse({ command }).success).toBe(false);
    }
    expect(sendToTerminalParams.safeParse({ command: "pnpm test --watch" }).success).toBe(true);
  });
});
