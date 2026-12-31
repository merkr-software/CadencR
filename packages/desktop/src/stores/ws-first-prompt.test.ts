// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import type { StoreAccessors } from "./ws-envelope-types";
import {
  followFirstPrompt,
  holdFirstPrompt,
  recoverFirstPrompt,
  reopenedSessionPatch,
  returnRefusedFirstPrompt,
  type HeldPrompt,
} from "./ws-first-prompt";
import type { SessionTransport } from "./ws-session-transport";
import { createSessionEntry, type SessionEntry } from "./ws-session-types";

const mocks = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  refresh: vi.fn(async () => {}),
  load: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { warning: mocks.warn, error: mocks.error } }));
vi.mock("@/lib/provisional/queries", () => ({
  refreshAfterProjectChange: mocks.refresh,
  loadFeature: mocks.load,
}));

const ID = "ws-feature-5";
const HELD: HeldPrompt = { text: "Fix it", attachments: [], sent: true, reopened: false };

function store(over: Partial<SessionEntry> = {}, firstPrompt: HeldPrompt | null = { ...HELD }) {
  const session = {
    ...createSessionEntry(),
    featureId: 5,
    serverSessionId: "srv",
    cwd: "/old",
    ...over,
  };
  const state: Record<string, unknown> = { sessions: { [ID]: session }, composerPrefill: null };
  const transport = {
    firstPrompts: firstPrompt ? [firstPrompt] : [],
  } as unknown as SessionTransport;
  const ctx = {
    transport: { get: () => transport },
    get: () => state,
    set: (patch: object) => Object.assign(state, patch),
    getSession: () => (state.sessions as Record<string, SessionEntry>)[ID],
  } as unknown as StoreAccessors;
  return { ctx, state, transport, session: () => ctx.getSession(ID) };
}

beforeEach(() => vi.clearAllMocks());

describe("returnRefusedFirstPrompt", () => {
  it("gives the text back and opens the new project when another device changed it", () => {
    const { ctx, state, session, transport } = store();
    expect(returnRefusedFirstPrompt(ctx, ID, { code: "FEATURE_PROJECT_CHANGED" })).toBe(true);
    expect(state.composerPrefill).toMatchObject({ sessionId: ID, text: "Fix it", restores: true });
    // What ran in the previous folder is dropped: the next session opens the new one.
    expect(session()).toMatchObject({ serverSessionId: "", cwd: null });
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), 5);
    expect(mocks.warn).toHaveBeenCalledOnce();
    expect(transport.firstPrompts).toEqual([]);
  });

  it("gives the text back when this screen opened the new project before the refusal came", () => {
    const opening = { serverSessionId: "", initRequestId: "init-2", cwd: "/new" };
    const { ctx, state, session } = store(opening, { ...HELD, reopened: true });
    expect(returnRefusedFirstPrompt(ctx, ID, { code: "FEATURE_PROJECT_CHANGED" })).toBe(true);
    expect(state.composerPrefill).toMatchObject({ text: "Fix it" });
    // The session opening there is the right one.
    expect(session()).toMatchObject({ initRequestId: "init-2", cwd: "/new" });
  });

  it("leaves a prompt that never left to whoever waits for its delivery", () => {
    const { ctx, state } = store({ serverSessionId: "" }, { ...HELD, sent: false });
    expect(returnRefusedFirstPrompt(ctx, ID, { code: "X", message: "No agent" })).toBe(false);
    expect(state.composerPrefill).toBeNull();
  });

  it("gives the text back and keeps any other refusal out of the transcript", () => {
    const { ctx, state, session } = store();
    const refusal = { code: "PROFILE_ERROR", message: "This profile is gone." };
    expect(returnRefusedFirstPrompt(ctx, ID, refusal)).toBe(true);
    expect(state.composerPrefill).toMatchObject({ text: "Fix it" });
    expect(mocks.error).toHaveBeenCalledWith("This profile is gone.", { scope: { featureId: 5 } });
    // Still a new conversation, in the same project.
    expect(session()).toMatchObject({ blocks: [], cwd: "/old", launchWorkspace: null });
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it.each([
    { code: "SETTINGS_INVALID", message: "Invalid settings" },
    { code: "SPAWN_FAILED", message: "No such file", blockId: "db-9" },
  ])("leaves $code to the transcript: it offers a repair, or is saved there", (refusal) => {
    const { ctx, state } = store();
    expect(returnRefusedFirstPrompt(ctx, ID, refusal)).toBe(false);
    expect(state.composerPrefill).toMatchObject({ text: "Fix it" });
  });

  it("gives nothing back once the prompt is in the transcript, or when none was sent", () => {
    const saved = store({
      blocks: [{ id: "m", type: "user_message", content: "Fix it" } as AgentBlockData],
    });
    expect(returnRefusedFirstPrompt(saved.ctx, ID, { code: "FEATURE_PROJECT_CHANGED" })).toBe(
      false,
    );
    expect(saved.state.composerPrefill).toBeNull();
    const none = store({}, null);
    expect(returnRefusedFirstPrompt(none.ctx, ID, { code: "FEATURE_PROJECT_CHANGED" })).toBe(false);
  });
});

const failure = { id: "ws-err-1", type: "error", content: "No agent" } as AgentBlockData;

it("gives a first prompt back under the error of a session that did not open", () => {
  const { ctx, state, session } = store({ blocks: [failure] });
  expect(returnRefusedFirstPrompt(ctx, ID, { code: "FEATURE_PROJECT_CHANGED" })).toBe(true);
  expect(state.composerPrefill).toMatchObject({ text: "Fix it" });
  // That error was the previous project's.
  expect(session().blocks).toEqual([]);
});

it("opens another session when the service closed this one, and blames no project", () => {
  const { ctx, state, session } = store();
  const refusal = { code: "SESSION_NOT_FOUND", message: "Send again." };
  expect(returnRefusedFirstPrompt(ctx, ID, refusal)).toBe(true);
  expect(state.composerPrefill).toMatchObject({ text: "Fix it" });
  expect(session().serverSessionId).toBe("");
  expect(mocks.error).toHaveBeenCalledWith("Send again.", { scope: { featureId: 5 } });
  expect(mocks.warn).not.toHaveBeenCalled();
});

it("keeps the messages of a conversation started elsewhere when it opens again", () => {
  const blocks = [{ id: "m", type: "user_message", content: "Sent" } as AgentBlockData];
  const { ctx, session } = store({ blocks });
  Object.assign(session(), reopenedSessionPatch(ctx.getSession(ID)));
  expect(session()).toMatchObject({ blocks, serverSessionId: "", cwd: null });
});

it("gives back both prompts sent before the first was answered", async () => {
  const { ctx, state, transport } = store();
  holdFirstPrompt(transport, "And the tests");
  await followFirstPrompt(transport, Promise.resolve());
  expect(returnRefusedFirstPrompt(ctx, ID, { code: "FEATURE_PROJECT_CHANGED" })).toBe(true);
  expect(state.composerPrefill).toMatchObject({ text: "Fix it\n\nAnd the tests" });
});

describe("recoverFirstPrompt", () => {
  it("gives back a prompt the connection lost", async () => {
    mocks.load.mockResolvedValue({ status: "provisional" });
    const { ctx, state } = store();
    await recoverFirstPrompt(ctx, ID);
    expect(state.composerPrefill).toMatchObject({ text: "Fix it", restores: true });
    expect(mocks.warn).toHaveBeenCalledOnce();
  });

  it("keeps the one that waited for the connection: it did not leave yet", async () => {
    mocks.load.mockResolvedValue({ status: "provisional" });
    const { ctx, state, transport } = store();
    holdFirstPrompt(transport, "And the tests");
    await recoverFirstPrompt(ctx, ID);
    expect(state.composerPrefill).toMatchObject({ text: "Fix it" });
    expect(transport.firstPrompts).toMatchObject([{ text: "And the tests", sent: false }]);
  });

  it("forgets one that never left: its own delivery gives it back", async () => {
    mocks.load.mockResolvedValue({ status: "provisional" });
    const { ctx, state, transport } = store({}, null);
    holdFirstPrompt(transport, "Fix it");
    const failed = followFirstPrompt(transport, Promise.reject(new Error("offline")));
    await expect(failed).rejects.toThrow("offline");
    expect(recoverFirstPrompt(ctx, ID)).toBeNull();
    expect(transport.firstPrompts).toEqual([]);
    expect(state.composerPrefill).toBeNull();
  });

  it("leaves alone one the service took, or cannot tell yet", async () => {
    const { ctx, state, transport } = store();
    mocks.load.mockResolvedValueOnce({ status: "active" });
    await recoverFirstPrompt(ctx, ID);
    mocks.load.mockRejectedValueOnce(new Error("offline"));
    await recoverFirstPrompt(ctx, ID);
    expect(state.composerPrefill).toBeNull();
    expect(transport.firstPrompts).toHaveLength(1);
  });
});
