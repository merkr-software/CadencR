// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingFirstPrompt } from "./pending-first-prompt";

const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

type Module = typeof import("./pending-first-prompt");

/** A fresh copy of the module: what a reloaded window starts from (nothing in memory). */
async function reloaded(): Promise<Module> {
  vi.resetModules();
  return import("./pending-first-prompt");
}

const SESSION = "ws-remote-node-b-99";
const KEY = `cadencr:remote-first-prompt:${SESSION}`;
const T0 = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const PROMPT: PendingFirstPrompt = {
  text: "Fix the login form",
  options: { branchSetup: { kind: "new_worktree", baseBranch: "main" } },
  selection: { providerId: "claude_code", modelId: "sonnet" },
  settings: {
    permissionMode: "plan",
    accessMode: "fullAccess",
    thinkingEffort: undefined,
    claudeProfile: "work",
    fastMode: true,
  },
};

describe("pending first prompt", () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.error.mockReset();
    toasts.info.mockReset();
  });

  it("hands the prompt over once, and keeps it stored until settled", async () => {
    const { stashFirstPrompt, takeFirstPrompt, settleFirstPrompt } = await reloaded();
    stashFirstPrompt(SESSION, PROMPT, T0);

    expect(takeFirstPrompt(SESSION, T0 + 1)).toBe(PROMPT);
    expect(takeFirstPrompt(SESSION, T0 + 2)).toBeNull();
    expect(localStorage.getItem(KEY)).not.toBeNull();

    settleFirstPrompt(SESSION);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(takeFirstPrompt(SESSION, T0 + 3)).toBeNull();
  });

  it("survives a reload while it is being sent", async () => {
    const first = await reloaded();
    first.stashFirstPrompt(SESSION, PROMPT, T0);
    expect(first.takeFirstPrompt(SESSION, T0 + 1)).toBe(PROMPT);

    const { takeFirstPrompt } = await reloaded();
    expect(takeFirstPrompt(SESSION, T0 + 2)).toEqual(PROMPT);
    expect(takeFirstPrompt(SESSION, T0 + 3)).toBeNull();
  });

  it("still hands it over after a reload, settings intact", async () => {
    (await reloaded()).stashFirstPrompt(SESSION, PROMPT, T0);

    const { takeFirstPrompt } = await reloaded();
    const taken = takeFirstPrompt(SESSION, T0 + 1_000);

    expect(taken).toEqual(PROMPT);
    expect(taken?.settings).toEqual({
      permissionMode: "plan",
      accessMode: "fullAccess",
      thinkingEffort: undefined,
      claudeProfile: "work",
      fastMode: true,
    });
    expect(taken !== null && "thinkingEffort" in taken.settings).toBe(true);
  });

  it("drops a prompt nobody opened within a day", async () => {
    (await reloaded()).stashFirstPrompt(SESSION, PROMPT, T0);

    const { takeFirstPrompt } = await reloaded();
    expect(takeFirstPrompt(SESSION, T0 + DAY + 1)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    // The launch toast promised it would be sent: say it was not.
    expect(toasts.info).toHaveBeenCalledTimes(1);
  });

  it("sweeps only expired prompts", async () => {
    const { stashFirstPrompt, sweepExpiredFirstPrompts } = await reloaded();
    const fresh = "ws-remote-node-b-100";
    stashFirstPrompt(SESSION, PROMPT, T0);
    stashFirstPrompt(fresh, PROMPT, T0 + 20 * 60 * 60 * 1000);
    localStorage.setItem("cadencr:other", "kept");

    sweepExpiredFirstPrompts(T0 + DAY + 1);

    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(`cadencr:remote-first-prompt:${fresh}`)).not.toBeNull();
    expect(localStorage.getItem("cadencr:other")).toBe("kept");
  });

  it("drops an unreadable prompt and says so", async () => {
    localStorage.setItem(KEY, "{not json");

    const { takeFirstPrompt } = await reloaded();
    expect(takeFirstPrompt(SESSION, T0)).toBeNull();
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("drops a stored prompt whose permission mode is unknown", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        savedAt: T0,
        prompt: { ...PROMPT, settings: { ...PROMPT.settings, permissionMode: "nope" } },
      }),
    );

    const { takeFirstPrompt } = await reloaded();
    expect(takeFirstPrompt(SESSION, T0)).toBeNull();
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });
});
