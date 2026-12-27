// @vitest-environment jsdom
// Focus assertions require jsdom's contenteditable behavior.
import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import { createRef } from "react";
import { beforeEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@/test-utils";
import { useIsMobile } from "@/hooks/useIsMobile";
import { AgentPromptBar, type AgentPromptBarHandle } from "./AgentPromptBar";
import {
  renderWithQueries,
  unsetSettings,
  noVirtualSkills,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  noVirtualSkills,
  unsetSettings(WORKSPACE_MCP_ENABLED_SETTING_KEY, PROJECT_MCP_ENABLED_SETTING_KEY),
);
beforeEach(rejectApiRequests);

vi.mock("@tanstack/react-hotkeys", () => ({ useHotkeys: vi.fn() }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: vi.fn() }));
vi.mock("@/hooks/usePromptDraft", () => ({
  usePromptDraft: () => ({ saveDraft: vi.fn() }),
}));
vi.mock("@/hooks/usePromptHistory", () => ({
  usePromptHistory: () => ({ addEntry: vi.fn(), resetNavigation: vi.fn() }),
}));
vi.mock("@/hooks/useImageAttachments", () => ({
  useImageAttachments: () => ({
    attachments: [],
    addFiles: vi.fn(),
    removeAttachment: vi.fn(),
    clearAttachments: vi.fn(),
    restoreAttachments: vi.fn(),
    dragHandlers: {},
    isDragging: false,
  }),
}));

beforeAll(() => {
  // Lexical measures the caret's range when focusing; jsdom has no range geometry.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterAll(() => {
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

describe.each(["mobile", "desktop"] as const)("AgentPromptBar focus on %s", (viewport) => {
  it.each(["success", "failure"] as const)(
    "handles send %s without reopening the mobile keyboard",
    async (outcome) => {
      const isMobile = viewport === "mobile";
      vi.mocked(useIsMobile).mockReturnValue(isMobile);
      let finishSend!: () => void;
      let failSend!: (error: Error) => void;
      const onSend = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            finishSend = resolve;
            failSend = reject;
          }),
      );
      const ref = createRef<AgentPromptBarHandle>();
      render(<AgentPromptBar ref={ref} onSend={onSend} onStop={vi.fn()} status="idle" />);
      const editor = screen.getByRole("textbox");
      await act(async () => ref.current?.setDraft("Retry this prompt"));
      act(() => editor.focus());
      expect(editor).toHaveFocus();

      // Dispatch without moving focus to the button, as a touch submission can do.
      if (isMobile) fireEvent.click(screen.getByLabelText("Send message"));
      else fireEvent.keyDown(editor, { key: "Enter" });

      expect(onSend).toHaveBeenCalledWith("Retry this prompt", undefined);
      expect(screen.getByLabelText("Send message")).toHaveAttribute("aria-busy", "true");
      if (isMobile) expect(editor).not.toHaveFocus();

      await act(async () => {
        if (outcome === "failure") failSend(new Error("Send failed"));
        else finishSend();
      });

      await waitFor(() => {
        expect(screen.getByLabelText("Send message")).toHaveAttribute("aria-busy", "false");
        if (isMobile) expect(editor).not.toHaveFocus();
        else expect(editor).toHaveFocus();
      });
      expect(editor.textContent).toBe(outcome === "failure" ? "Retry this prompt" : "");
    },
  );
});

describe("AgentPromptBar while the user types the next message", () => {
  it("keeps the caret on a phone when the send before it fails", async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    const sending = Promise.withResolvers<void>();
    const ref = createRef<AgentPromptBarHandle>();
    render(
      <AgentPromptBar ref={ref} onSend={() => sending.promise} onStop={vi.fn()} status="idle" />,
    );
    const editor = screen.getByRole("textbox");
    await act(async () => ref.current?.setDraft("First"));
    fireEvent.click(screen.getByLabelText("Send message"));
    await act(async () => ref.current?.setDraft("Second"));
    act(() => editor.focus());

    await act(async () => sending.reject(new Error("Send failed")));

    await waitFor(() => expect(editor.textContent).toContain("First"));
    expect(editor).toHaveFocus();
    expect(document.getSelection()?.rangeCount).toBe(1);
  });
});

describe("AgentPromptBar in a pane the user has left", () => {
  it.each(["success", "failure"] as const)(
    "leaves the focus where it is once the send ends in %s",
    async (outcome) => {
      vi.mocked(useIsMobile).mockReturnValue(false);
      const sending = Promise.withResolvers<void>();
      const ref = createRef<AgentPromptBarHandle>();
      const pane = (inUse: boolean) => (
        <>
          <AgentPromptBar
            ref={ref}
            onSend={() => sending.promise}
            onStop={vi.fn()}
            status="idle"
            disableShortcuts={!inUse}
          />
          <input aria-label="Another pane" />
        </>
      );
      const view = render(pane(true));
      const editor = screen.getByLabelText("Message to the agent");
      await act(async () => ref.current?.setDraft("Run the tests"));
      act(() => editor.focus());
      fireEvent.keyDown(editor, { key: "Enter" });

      const other = screen.getByLabelText("Another pane");
      act(() => other.focus());
      view.rerender(pane(false));
      await act(async () => {
        if (outcome === "failure") sending.reject(new Error("Send failed"));
        else sending.resolve();
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Send message")).toHaveAttribute("aria-busy", "false"),
      );
      await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

      expect(other).toHaveFocus();
      expect(editor.textContent).toBe(outcome === "failure" ? "Run the tests" : "");
    },
  );
});
