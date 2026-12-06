import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import {
  ConversationUiActionsContext,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import { UiAskGate } from "@/components/generative-ui/UiAskGate";
import { useGenerativeUiStore } from "@/lib/generative-ui/ui-state-store";

const api = vi.hoisted(() => ({
  listUiAsks: vi.fn(),
  answerUiAsk: vi.fn(),
  status: { status: "question", kind: "question" } as { status: string; kind: string | null },
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  listFeatureUiAsks: api.listUiAsks,
  answerFeatureUiAsk: api.answerUiAsk,
}));
vi.mock("@/stores/session-status-selectors", () => ({
  useFeatureStatus: () => api.status,
}));
vi.mock("@/stores/pending-gate-popover-selectors", () => ({
  useFeaturePendingRequestId: () => "req-1",
}));

const ASK = {
  request_id: "req-1",
  session_id: 7,
  title: "Pick the storage engine",
  created_at: "2026-12-05T10:00:00Z",
  spec: {
    root: "main",
    state: { engine: "sqlite" },
    elements: {
      main: { type: "Stack", props: {}, children: ["postgres", "send"] },
      postgres: {
        type: "OptionCard",
        props: { value: "postgres", title: "Postgres", selected: { $bindState: "/engine" } },
        children: [],
      },
      send: {
        type: "Button",
        props: { label: "Confirm" },
        on: { press: { action: "submit", params: { button: "confirm" } } },
        children: [],
      },
    },
  },
};

const ACTIONS: ConversationUiActions = {
  scope: "ws-feature-3",
  workspaceRoot: "/repo",
  submitForm: vi.fn(() => Promise.resolve()),
  openFile: vi.fn(),
  runInTerminal: vi.fn(),
};

function renderGate() {
  return render(
    <ConversationUiActionsContext.Provider value={ACTIONS}>
      <UiAskGate featureId={3} />
    </ConversationUiActionsContext.Provider>,
  );
}

beforeEach(() => {
  api.status = { status: "question", kind: "question" };
  api.listUiAsks.mockResolvedValue([ASK]);
  api.answerUiAsk.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  useGenerativeUiStore.setState({ widgets: {}, submissions: {} });
});

describe("UiAskGate", () => {
  it("returns the button and the widget's state to the waiting agent at once", async () => {
    renderGate();
    expect(await screen.findByText("Pick the storage engine")).toBeInTheDocument();
    // The widget is a lazy chunk: under a loaded test run it can take a while.
    fireEvent.click(await screen.findByRole("button", { name: /Postgres/ }, { timeout: 5_000 }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(api.answerUiAsk).toHaveBeenCalledWith(3, "req-1", {
        outcome: "submitted",
        button: "confirm",
        values: { engine: "postgres" },
      }),
    );
    // The list is read again: the answered card leaves even when another ask keeps the gate.
    await waitFor(() => expect(api.listUiAsks).toHaveBeenCalledTimes(2));
    // Locked until the gate closes; never a new conversation message.
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled());
    expect(ACTIONS.submitForm).not.toHaveBeenCalled();
  });

  it("answers cancelled when dismissed", async () => {
    renderGate();
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(api.answerUiAsk).toHaveBeenCalledWith(3, "req-1", { outcome: "cancelled" }),
    );
  });

  it("drops an ask another device answered first", async () => {
    api.listUiAsks.mockResolvedValueOnce([ASK]).mockResolvedValue([]);
    api.answerUiAsk.mockRejectedValue(new Error("UI_ASK_NOT_FOUND"));
    renderGate();
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText("Pick the storage engine")).toBeNull());
    expect(api.listUiAsks).toHaveBeenCalledTimes(2);
  });

  it("stays out of the way unless the session awaits the user", () => {
    api.status = { status: "agent", kind: null };
    const { container } = renderGate();
    expect(container).toBeEmptyDOMElement();
    expect(api.listUiAsks).not.toHaveBeenCalled();
  });

  it("says when the request cannot be loaded", async () => {
    api.listUiAsks.mockRejectedValue(new Error("offline"));
    renderGate();
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  });
});
