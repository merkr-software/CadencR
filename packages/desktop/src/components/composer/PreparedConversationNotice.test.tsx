import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePreparedConversationStore } from "@/stores/prepared-conversation-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import type { AgentBlockData } from "@/types/agent-block";
import { render, screen, waitFor } from "@/test-utils";

import { ComposerContextProvider, type ComposerContextValue } from "./ComposerContext";
import { PreparedConversationNotice } from "./PreparedConversationNotice";

const mocks = vi.hoisted(() => ({ discard: vi.fn(), navigate: vi.fn(), toastError: vi.fn() }));
const info = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast")>();
  return { ...actual, toast: Object.assign(actual.toast, { info }) };
});
vi.mock("@/lib/plugin-pages/prepare-conversation", () => ({
  discardPreparedConversation: mocks.discard,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/api-errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-errors")>()),
  toastError: mocks.toastError,
}));

function notice(isFirstPrompt = true) {
  const value = { featureId: 12, wsSessionId: "ws-12", isFirstPrompt } as ComposerContextValue;
  return (
    <ComposerContextProvider value={value}>
      <PreparedConversationNotice />
    </ComposerContextProvider>
  );
}

function conversation(blocks: AgentBlockData[]) {
  useWsSessionStore.setState({ sessions: { "ws-12": { ...createSessionEntry(), blocks } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  conversation([]);
  usePreparedConversationStore.setState({
    records: { 12: { pluginId: "tickets", pageName: "Tickets", projectId: 3 } },
  });
});

describe("PreparedConversationNotice", () => {
  it("cancels by removing the conversation, then goes back to the page", async () => {
    mocks.discard.mockResolvedValue("removed");
    const { user } = render(notice());
    expect(screen.getByText("Tickets")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.discard).toHaveBeenCalledWith(expect.anything(), 12, 3);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: "/pages/$pluginId", params: { pluginId: "tickets" } }),
      ),
    );
  });

  it("stays, and says why, when the conversation could not be removed", async () => {
    mocks.discard.mockRejectedValue(new Error("offline"));
    const { user } = render(notice());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("stays in the conversation, and says so, when a message was sent meanwhile", async () => {
    mocks.discard.mockResolvedValue("in-use");
    const { user } = render(notice());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(info).toHaveBeenCalled());
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("comes back once a history that failed to load is read again", () => {
    // Without a history, the composer cannot say whether this is the first prompt.
    const { rerender } = render(notice(false));
    expect(screen.queryByText("Tickets")).toBeNull();
    rerender(notice(true));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("goes away with the first message, for good", () => {
    conversation([{ id: "1" } as AgentBlockData]);
    render(notice(false));
    expect(screen.queryByText("Tickets")).toBeNull();
    expect(usePreparedConversationStore.getState().records).toEqual({});
  });
});
