// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remoteRowId } from "@/lib/mesh/remote-row-ids";
import {
  machineDraftStorageKey,
  useMachinePromptDraft,
  type MachineConversationRef,
} from "./useMachinePromptDraft";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toasts }));

const A: MachineConversationRef = {
  nodeId: "node-b",
  uuid: "aaaaaaaa-0000-4000-8000-00000000000a",
};
const B: MachineConversationRef = {
  nodeId: "node-c",
  uuid: "aaaaaaaa-0000-4000-8000-00000000000b",
};

function stored(ref: MachineConversationRef): string | null {
  return localStorage.getItem(machineDraftStorageKey(ref));
}

function renderDraft(initial: MachineConversationRef | undefined) {
  return renderHook(({ conversation }) => useMachinePromptDraft(conversation), {
    initialProps: { conversation: initial },
  });
}

describe("useMachinePromptDraft", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    toasts.error.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the draft by the conversation's row handle", () => {
    const { result, rerender } = renderDraft(A);
    expect(result.current.draftFeatureId).toBe(remoteRowId(A.uuid));
    rerender({ conversation: undefined });
    expect(result.current.draftFeatureId).toBeNull();
    expect(result.current.initialDraft).toBeNull();
  });

  it("writes at most every 300 ms", () => {
    const { result } = renderDraft(A);

    act(() => result.current.saveDraft("hel"));
    act(() => result.current.saveDraft("hello"));
    act(() => vi.advanceTimersByTime(299));
    expect(stored(A)).toBeNull();

    act(() => vi.advanceTimersByTime(1));
    expect(stored(A)).toBe(JSON.stringify("hello"));

    act(() => result.current.saveDraft(null));
    act(() => vi.advanceTimersByTime(300));
    expect(stored(A)).toBeNull();
  });

  it("keeps one draft per conversation across switches", () => {
    const { result, rerender } = renderDraft(A);
    act(() => result.current.saveDraft("draft of A"));
    act(() => vi.advanceTimersByTime(300));

    rerender({ conversation: B });
    expect(result.current.initialDraft).toBeNull();

    rerender({ conversation: A });
    expect(result.current.initialDraft).toBe("draft of A");
  });

  it("writes what was typed when leaving the conversation, to that conversation", () => {
    const { result, rerender } = renderDraft(A);
    act(() => result.current.saveDraft("typed in A"));

    rerender({ conversation: B });
    expect(stored(A)).toBe(JSON.stringify("typed in A"));
    expect(stored(B)).toBeNull();
  });

  it("flushes the pending write on unmount", () => {
    const { result, unmount } = renderDraft(A);
    act(() => result.current.saveDraft("last words"));
    unmount();
    expect(stored(A)).toBe(JSON.stringify("last words"));
  });

  it("resets an unreadable draft and says so", () => {
    localStorage.setItem(machineDraftStorageKey(A), "{oops");
    const { result } = renderDraft(A);
    expect(result.current.initialDraft).toBeNull();
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(stored(A)).toBeNull();
  });
});
