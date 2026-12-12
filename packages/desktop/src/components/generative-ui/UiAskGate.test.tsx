import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { rejectApiRequests } from "@/test/reject-api-requests";
import {
  ConversationUiActionsContext,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import { UiAskGate } from "@/components/generative-ui/UiAskGate";
import { useGenerativeUiStore } from "@/lib/generative-ui/ui-state-store";
import { useSessionStatusStore } from "@/stores/session-status-store";
// Load the real widget during collection. Its cold module graph can outlast
// the whole interaction test under load. The gate still renders via Suspense.
import "./GenerativeUiFence";

const api = vi.hoisted(() => ({
  listUiAsks: vi.fn(),
  answerUiAsk: vi.fn(),
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  listFeatureUiAsks: api.listUiAsks,
  answerFeatureUiAsk: api.answerUiAsk,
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

const ACTIONS = {
  scope: "ws-feature-3",
  workspaceRoot: "/repo",
  submitForm: vi.fn(() => Promise.resolve()),
  openFile: vi.fn(),
  runInTerminal: vi.fn(),
} satisfies ConversationUiActions;

function renderGate() {
  return render(
    <ConversationUiActionsContext.Provider value={ACTIONS}>
      <UiAskGate featureId={3} />
    </ConversationUiActionsContext.Provider>,
  );
}

function resumeAgent() {
  useSessionStatusStore.setState({
    bySession: { [ASK.session_id]: { featureId: 3, seq: 2, status: "agent", kind: null } },
  });
}

beforeEach(rejectApiRequests);
beforeEach(() => {
  useSessionStatusStore.setState({
    bySession: {
      [ASK.session_id]: {
        featureId: 3,
        seq: 1,
        status: "question",
        kind: "question",
        requestId: ASK.request_id,
      },
    },
  });
  api.listUiAsks.mockReset().mockResolvedValue([ASK]);
  api.answerUiAsk.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  ACTIONS.submitForm.mockClear();
  act(() => useSessionStatusStore.setState({ bySession: {} }));
  useGenerativeUiStore.setState({ widgets: {}, submissions: {} });
});

describe("UiAskGate", () => {
  it("sends the button and state once and stays locked until the agent resumes", async () => {
    const answer = Promise.withResolvers<void>();
    api.answerUiAsk.mockReturnValueOnce(answer.promise);
    renderGate();
    expect(await screen.findByText("Pick the storage engine")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Postgres/ }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(api.answerUiAsk).toHaveBeenCalledWith(3, "req-1", {
        outcome: "submitted",
        button: "confirm",
        values: { engine: "postgres" },
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Sending");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(api.listUiAsks).toHaveBeenCalledOnce();
    await act(async () => answer.resolve());
    // The refetch still lists this ask until the session status catches up.
    await waitFor(() => expect(api.listUiAsks).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    act(resumeAgent);
    expect(screen.queryByText(ASK.title)).not.toBeInTheDocument();
    expect(api.answerUiAsk).toHaveBeenCalledOnce();
    expect(ACTIONS.submitForm).not.toHaveBeenCalled();
  });

  it.each([
    { scenario: "answers cancelled when dismissed", answeredElsewhere: false },
    { scenario: "drops an ask another device answered first", answeredElsewhere: true },
  ])("$scenario", async ({ answeredElsewhere }) => {
    api.listUiAsks.mockResolvedValueOnce([ASK]).mockResolvedValue([]);
    if (answeredElsewhere) api.answerUiAsk.mockRejectedValue(new Error("UI_ASK_NOT_FOUND"));
    renderGate();
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText(ASK.title)).not.toBeInTheDocument());
    expect(api.answerUiAsk).toHaveBeenCalledExactlyOnceWith(3, "req-1", { outcome: "cancelled" });
    expect(api.listUiAsks).toHaveBeenCalledTimes(2);
  });

  it("stays out of the way unless the session awaits the user", () => {
    resumeAgent();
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
