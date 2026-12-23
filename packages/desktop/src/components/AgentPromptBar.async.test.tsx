/**
 * Async-onSend behavior for `AgentPromptBar`.
 *
 * Split out from `AgentPromptBar.test.tsx` to keep both files under the
 * 400-line cap. Covers the contract added so that callers (e.g.
 * ws-session.$sessionId, which awaits worktree-settings persistence
 * before sending the prompt) don't drop the user's text on failure:
 *
 *   - Rejected onSend → typed text restored, user can retry.
 *   - Resolved onSend → input cleared.
 *   - In-flight onSend → send button shows busy state and is disabled, while
 *     the editor stays typeable (a send can wait for a socket to reopen).
 *
 * Mock setup mirrors the sibling test file.
 */
import { forwardRef, useImperativeHandle, useRef, useState, type ForwardedRef } from "react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@/test-utils";
import type { EnqueueSessionPromptMutationVariables } from "@/api/generated";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import userEvent from "@testing-library/user-event";
import {
  renderWithQueries,
  unsetSettings,
  noVirtualSkills,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(noVirtualSkills, unsetSettings("composer_context_meter_display"));
beforeEach(rejectApiRequests);

const attachmentMocks = vi.hoisted(() => ({
  attachments: [] as Array<{
    id: string;
    fileName: string;
    base64: string;
    mimeType: string;
    previewUrl: string;
  }>,
  clearAttachments: vi.fn(),
  restoreAttachments: vi.fn(),
}));

vi.mock("@tanstack/react-hotkeys", () => ({
  useHotkeys: vi.fn(),
}));

const enqueue = vi.hoisted(() =>
  vi.fn<(request: EnqueueSessionPromptMutationVariables) => Promise<void>>(),
);
vi.mock("@/api/generated", async (original) => ({
  ...(await original<typeof import("@/api/generated")>()),
  // The composer queues through its target's transport, which calls these.
  enqueueSessionPrompt: (sessionId: number, data: EnqueueSessionPromptMutationVariables["data"]) =>
    enqueue({ sessionId, data }),
  listSessionPromptQueue: () => Promise.resolve([]),
}));

const draftMocks = vi.hoisted(() => ({ saveDraft: vi.fn() }));

vi.mock("@/hooks/usePromptDraft", () => ({
  usePromptDraft: vi.fn(() => ({ saveDraft: draftMocks.saveDraft })),
}));

vi.mock("@/hooks/usePromptHistory", () => ({
  usePromptHistory: vi.fn(() => ({
    addEntry: vi.fn(),
    history: [],
    navigateUp: vi.fn(),
    navigateDown: vi.fn(),
    reset: vi.fn(),
    resetNavigation: vi.fn(),
  })),
}));

vi.mock("@/hooks/useFileMention", () => ({
  useFileMention: vi.fn(() => ({
    open: false,
    query: "",
    filteredFiles: [],
    selectedIndex: 0,
    handleKeyDown: vi.fn(),
    handleChange: vi.fn(),
    selectFile: vi.fn(),
    triggerMention: vi.fn(),
    close: vi.fn(),
  })),
}));

vi.mock("@/hooks/useSlashCommand", () => ({
  useSlashCommand: vi.fn(() => ({
    open: false,
    query: "",
    filteredCommands: [],
    selectedIndex: 0,
    handleKeyDown: vi.fn(),
    handleChange: vi.fn(),
    selectCommand: vi.fn(),
    close: vi.fn(),
  })),
}));

vi.mock("@/hooks/useImageAttachments", () => ({
  useImageAttachments: vi.fn(() => ({
    attachments: attachmentMocks.attachments,
    addFiles: vi.fn(),
    removeAttachment: vi.fn(),
    clearAttachments: attachmentMocks.clearAttachments,
    restoreAttachments: attachmentMocks.restoreAttachments,
    dragHandlers: {},
    isDragging: false,
  })),
}));

vi.mock("./prompt-editor/PromptEditor", () => {
  const MockPromptEditor = forwardRef(function MockPromptEditor(
    {
      initialText,
      onChange,
      placeholder,
      disabled,
      onEnterSend,
    }: {
      initialText?: string;
      onChange?: (text: string) => void;
      placeholder?: string;
      disabled?: boolean;
      onEnterSend?: () => boolean;
    },
    ref: ForwardedRef<{
      focus: () => void;
      blur: () => void;
      clear: () => void;
      setText: (text: string) => void;
      getText: () => string;
    }>,
  ) {
    const [value, setValue] = useState(initialText ?? "");
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => textareaRef.current?.focus(),
        blur: () => textareaRef.current?.blur(),
        clear: () => {
          setValue("");
          onChange?.("");
        },
        setText: (text: string) => {
          setValue(text);
          // Lexical reports an imperative restore after the send runner settles.
          queueMicrotask(() => onChange?.(text));
        },
        getText: () => value,
      }),
      [onChange, value],
    );

    return (
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          onChange?.(event.target.value);
        }}
        placeholder={placeholder}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || !onEnterSend) return;
          const consumed = onEnterSend();
          if (consumed) event.preventDefault();
        }}
      />
    );
  });

  return { PromptEditor: MockPromptEditor };
});

import { AgentPromptBar } from "./AgentPromptBar";

describe("AgentPromptBar async onSend", () => {
  const onStop = vi.fn();
  const pendingPermission = {
    toolName: "Bash",
    input: { command: "ls /tmp" },
    description: "Run a bash command",
    pattern: "Bash(/tmp:*)",
    requestId: "req-1",
  };

  beforeEach(() => {
    attachmentMocks.attachments = [];
    attachmentMocks.clearAttachments.mockClear();
    attachmentMocks.restoreAttachments.mockClear();
    draftMocks.saveDraft.mockClear();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    useWsSessionStore.setState({ sessions: {} });
  });

  it("retries an unconfirmed queue request even after the turn ends, then starts a new intent", async () => {
    const user = userEvent.setup();
    const direct = vi.fn();
    const bar = (status: "agent" | "idle") => (
      <AgentPromptBar
        sessionId={42}
        steeringAcknowledged={false}
        onSend={direct}
        onStop={onStop}
        status={status}
      />
    );
    enqueue
      .mockReset()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValue(undefined);
    const view = render(bar("agent"));
    const editor = screen.getByRole("textbox");
    await user.type(editor, "again{Enter}");
    await waitFor(() => expect(editor).toHaveValue("again"));
    expect(enqueue).toHaveBeenCalledWith({
      sessionId: 42,
      data: { content: "again", message_uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    });
    view.rerender(bar("idle"));
    await user.click(screen.getByLabelText("Send message"));
    expect(editor).toHaveValue("");
    expect(direct).not.toHaveBeenCalled();
    expect(enqueue.mock.calls[1]).toEqual(enqueue.mock.calls[0]);
    view.rerender(bar("agent"));
    await user.type(editor, "again{Enter}");
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(enqueue.mock.calls[2][0].data.message_uuid).not.toBe(
      enqueue.mock.calls[0][0].data.message_uuid,
    );
  });

  it("keeps the original identity when a retry is refused after a timeout", async () => {
    const user = userEvent.setup();
    enqueue
      .mockReset()
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 504 } })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 401 } })
      .mockResolvedValue(undefined);
    render(
      <AgentPromptBar
        sessionId={44}
        steeringAcknowledged={false}
        onSend={vi.fn()}
        onStop={onStop}
        status="agent"
      />,
    );
    const editor = screen.getByRole("textbox");
    await user.type(editor, "retry{Enter}");
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(enqueue.mock.calls[2]).toEqual(enqueue.mock.calls[0]);
    expect(editor).toHaveValue("");
  });

  it("starts a fresh queue intent after a deliberate edit, even for identical text", async () => {
    const user = userEvent.setup();
    enqueue
      .mockReset()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValue(undefined);
    render(
      <AgentPromptBar
        sessionId={43}
        steeringAcknowledged={false}
        onSend={vi.fn()}
        onStop={onStop}
        status="agent"
      />,
    );
    const editor = screen.getByRole("textbox");
    await user.type(editor, "again{Enter}");
    await waitFor(() => expect(editor).toHaveValue("again"));
    await user.clear(editor);
    await user.type(editor, "again{Enter}");
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[1][0].data.message_uuid).not.toBe(
      enqueue.mock.calls[0][0].data.message_uuid,
    );
  });

  it("restores the draft when async onSend rejects (so the user can retry)", async () => {
    const user = userEvent.setup();
    const failingOnSend = vi.fn().mockRejectedValue(new Error("save failed"));

    render(<AgentPromptBar onSend={failingOnSend} onStop={onStop} status="idle" />);

    await user.type(screen.getByRole("textbox"), "Need to retry");
    await user.click(screen.getByLabelText("Send message"));

    await screen.findByRole("textbox");
    expect(failingOnSend).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox")).toHaveValue("Need to retry");
  });

  it("clears the draft when async onSend resolves successfully", async () => {
    const user = userEvent.setup();
    const okOnSend = vi.fn().mockResolvedValue(undefined);

    render(<AgentPromptBar onSend={okOnSend} onStop={onStop} status="idle" />);

    await user.type(screen.getByRole("textbox"), "Send me");
    await user.click(screen.getByLabelText("Send message"));

    await screen.findByRole("textbox");
    expect(okOnSend).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("keeps the draft editable until the selected profile is confirmed", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    const session = createSessionEntry();
    useWsSessionStore.setState({ sessions: { s1: session } });
    render(<AgentPromptBar wsSessionId="s1" onSend={onSend} onStop={onStop} status="idle" />);

    const editor = screen.getByRole("textbox");
    const send = screen.getByLabelText("Send message");
    await user.type(editor, "Use my");
    expect(send).toBeEnabled();

    act(() => {
      useWsSessionStore.setState({
        sessions: { s1: { ...session, pendingCommandActions: ["profile.set"] } },
      });
      fireEvent.keyDown(editor, { key: "Enter" });
    });
    expect(send).toBeDisabled();
    expect(screen.getByTitle("Waiting to apply")).toHaveAttribute("role", "status");
    await user.type(editor, " chosen profile{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(editor).toHaveValue("Use my chosen profile");

    act(() => useWsSessionStore.setState({ sessions: { s1: session } }));
    expect(screen.queryByTitle("Waiting to apply")).toBeNull();
    await user.click(send);
    expect(onSend).toHaveBeenCalledWith("Use my chosen profile", undefined);
  });

  it("shows a busy/loading state on the send button while async onSend is in flight", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const slowOnSend = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );

    render(<AgentPromptBar onSend={slowOnSend} onStop={onStop} status="idle" />);
    await user.type(screen.getByRole("textbox"), "queued");
    await user.click(screen.getByLabelText("Send message"));

    const btn = screen.getByLabelText("Send message");
    expect(btn).toHaveAttribute("aria-busy", "true");
    expect(btn).toBeDisabled();
    expect(screen.getByRole("textbox")).toBeEnabled();

    resolveSend();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message")).toHaveAttribute("aria-busy", "false"),
    );
  });

  it("keeps the persisted draft until an in-flight send is delivered", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const slowOnSend = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );

    render(<AgentPromptBar onSend={slowOnSend} onStop={onStop} status="idle" />);
    await user.type(screen.getByRole("textbox"), "queued");
    draftMocks.saveDraft.mockClear();
    await user.click(screen.getByLabelText("Send message"));

    // The send-time clear must not overwrite the draft: an app closed now
    // restores "queued" on the next launch.
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "Sending…");
    expect(draftMocks.saveDraft).not.toHaveBeenCalled();

    resolveSend();
    await waitFor(() => expect(draftMocks.saveDraft).toHaveBeenCalledWith(null));
    expect(draftMocks.saveDraft).not.toHaveBeenCalledWith("");
  });

  it("keeps text typed during an in-flight send as the next draft", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const slowOnSend = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );

    render(<AgentPromptBar onSend={slowOnSend} onStop={onStop} status="idle" />);
    await user.type(screen.getByRole("textbox"), "first");
    await user.click(screen.getByLabelText("Send message"));
    await user.type(screen.getByRole("textbox"), "next idea");
    // Enter must not send a second prompt while the first one waits.
    await user.keyboard("{Enter}");
    expect(slowOnSend).toHaveBeenCalledTimes(1);

    resolveSend();
    await waitFor(() => expect(draftMocks.saveDraft).toHaveBeenCalledWith("next idea"));
    expect(draftMocks.saveDraft).not.toHaveBeenCalledWith(null);
    expect(screen.getByRole("textbox")).toHaveValue("next idea");
  });

  it("restores a failed send ahead of the text typed while it waited", async () => {
    const user = userEvent.setup();
    let rejectSend: (error: Error) => void = () => {};
    const slowOnSend = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSend = reject;
        }),
    );

    render(<AgentPromptBar onSend={slowOnSend} onStop={onStop} status="idle" />);
    await user.type(screen.getByRole("textbox"), "first");
    await user.click(screen.getByLabelText("Send message"));
    await user.type(screen.getByRole("textbox"), "second");

    await act(async () => rejectSend(new Error("socket closed")));
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("first\n\nsecond"));
  });

  it("stays typeable but cannot send while the access mode is pending", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();

    render(<AgentPromptBar onSend={onSend} onStop={onStop} status="idle" disabled />);
    await user.type(screen.getByRole("textbox"), "typed early");

    expect(screen.getByRole("textbox")).toHaveValue("typed early");
    expect(screen.getByLabelText("Send message")).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("restores image attachments when async onSend rejects", async () => {
    const user = userEvent.setup();
    const image = {
      id: "img-1",
      fileName: "screen.png",
      base64: "abc123",
      mimeType: "image/png",
      kind: "image" as const,
      previewUrl: "blob:test",
    };
    attachmentMocks.attachments = [image];
    const failingOnSend = vi.fn().mockRejectedValue(new Error("save failed"));

    render(<AgentPromptBar onSend={failingOnSend} onStop={onStop} status="idle" />);

    await user.click(screen.getByLabelText("Send message"));

    expect(failingOnSend).toHaveBeenCalledWith("", [
      { base64: "abc123", fileName: "screen.png", kind: "image", mimeType: "image/png" },
    ]);
    expect(attachmentMocks.clearAttachments).toHaveBeenCalledWith({
      revokeObjectUrls: false,
    });
    expect(attachmentMocks.restoreAttachments).toHaveBeenCalledWith([image]);
  });

  it("keeps the prompt visible and blocks Enter while delaying a permission request", async () => {
    vi.useFakeTimers();
    const onSend = vi.fn();
    const onPermissionDecision = vi.fn();
    const { rerender } = render(<AgentPromptBar onSend={onSend} onStop={onStop} status="agent" />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep typing" } });
    rerender(
      <AgentPromptBar
        onSend={onSend}
        onStop={onStop}
        status="agent"
        pendingPermission={pendingPermission}
        onPermissionDecision={onPermissionDecision}
      />,
    );

    expect(screen.getByRole("textbox")).toHaveValue("Keep typing");
    expect(screen.getByText(/Permission request pending/i)).toBeInTheDocument();
    expect(screen.queryByText(/Permission Required/i)).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(999));
    expect(screen.getByRole("textbox")).toHaveValue("Keep typing");
    expect(screen.queryByText(/Permission Required/i)).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(/Permission Required/i)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("restarts the permission delay when typing continues", () => {
    vi.useFakeTimers();
    const onSend = vi.fn();
    const onPermissionDecision = vi.fn();
    const { rerender } = render(<AgentPromptBar onSend={onSend} onStop={onStop} status="agent" />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Still" } });
    rerender(
      <AgentPromptBar
        onSend={onSend}
        onStop={onStop}
        status="agent"
        pendingPermission={pendingPermission}
        onPermissionDecision={onPermissionDecision}
      />,
    );
    act(() => vi.advanceTimersByTime(700));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Still typing" } });
    act(() => vi.advanceTimersByTime(999));

    expect(screen.getByRole("textbox")).toHaveValue("Still typing");
    expect(screen.getByText(/Permission request pending/i)).toBeInTheDocument();
    expect(screen.queryByText(/Permission Required/i)).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(/Permission Required/i)).toBeInTheDocument();
  });
});
