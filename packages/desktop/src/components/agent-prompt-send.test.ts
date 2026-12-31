// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAgentPromptSend, type RunSendDeps } from "./agent-prompt-send";

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));

function deps(): RunSendDeps {
  return {
    editorRef: { current: null },
    setText: vi.fn(),
    clearAttachments: vi.fn(),
    restoreAttachments: vi.fn(),
    saveDraft: vi.fn(),
    saveAttachments: vi.fn(),
    addHistoryEntry: vi.fn(),
    getAttachments: () => [],
    textRef: { current: "" },
    interactedRef: { current: false },
    sendInFlightRef: { current: false },
    takesFocusRef: { current: false },
  };
}

/** The app may close while a send waits: what is saved of the draft stays until then. */
describe("what is saved of a prompt being sent", () => {
  it("goes once it is delivered, its files with its text", async () => {
    const given = deps();
    const { result } = renderHook(() => useAgentPromptSend(given));
    let deliver = (): void => {};
    let sent = Promise.resolve();
    act(() => {
      sent = result.current.runSend(() => new Promise<void>((done) => (deliver = done)), "Fix it");
    });
    expect(given.clearAttachments).toHaveBeenCalled();
    expect(given.saveDraft).not.toHaveBeenCalled();
    expect(given.saveAttachments).not.toHaveBeenCalled();
    await act(async () => {
      deliver();
      await sent;
    });
    expect(given.saveDraft).toHaveBeenCalledExactlyOnceWith(null);
    expect(given.saveAttachments).toHaveBeenCalledOnce();
  });

  it("stays when it could not be delivered", async () => {
    const given = deps();
    const { result } = renderHook(() => useAgentPromptSend(given));
    await act(() => result.current.runSend(() => Promise.reject(new Error("closed")), "Fix it"));
    expect(given.saveDraft).toHaveBeenCalledExactlyOnceWith("Fix it");
    expect(given.restoreAttachments).toHaveBeenCalledOnce();
    expect(given.saveAttachments).not.toHaveBeenCalled();
  });
});
