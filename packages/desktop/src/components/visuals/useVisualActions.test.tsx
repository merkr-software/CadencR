import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@/test-utils";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import type { VisualAction } from "@/components/visuals/VisualFrame";
import { useVisualActions } from "@/components/visuals/useVisualActions";
import {
  syncScopeSubmissions,
  useGenerativeUiStore,
  widgetHash,
} from "@/lib/generative-ui/ui-state-store";

const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toasts.error, info: toasts.info, success: vi.fn() } }));

const CODE = "<button>Pick</button>";

afterEach(() => {
  useGenerativeUiStore.setState({ widgets: {}, submissions: {} });
  vi.clearAllMocks();
});

function makeActions(): ConversationUiActions {
  return {
    scope: "ws-1",
    workspaceRoot: "/repo",
    submitForm: vi.fn(() => Promise.resolve()),
    openFile: vi.fn(),
    runInTerminal: vi.fn(),
  };
}

function action(name: VisualAction["name"], params: unknown): VisualAction {
  return { type: "cadencr-visual:action", name, params };
}

describe("useVisualActions", () => {
  it("sends the visual's values once, then refuses to send again", async () => {
    const actions = makeActions();
    const { result } = renderHook(() => useVisualActions(CODE, actions));
    act(() =>
      result.current.onAction(action("submit", { values: { color: "blue" }, button: "pick" })),
    );
    act(() => result.current.onAction(action("submit", { values: { color: "red" } })));
    await waitFor(() => expect(actions.submitForm).toHaveBeenCalledTimes(1));
    expect(actions.submitForm).toHaveBeenCalledWith({
      widget: widgetHash(`cadencr-html\n${CODE}`),
      button: "pick",
      state: { color: "blue" },
    });

    // Once the transcript holds the answer, the visual is answered for good.
    act(() =>
      syncScopeSubmissions(
        "ws-1",
        new Map([
          [
            widgetHash(`cadencr-html\n${CODE}`),
            {
              messageUuid: "m-1",
              button: "pick",
              state: { color: "blue" },
              sentAt: null,
              delivery: "sent",
            },
          ],
        ]),
      ),
    );
    act(() => result.current.onAction(action("submit", { values: {} })));
    expect(toasts.info).toHaveBeenCalled();
    expect(actions.submitForm).toHaveBeenCalledTimes(1);
  });

  it("refuses malformed params and files outside the workspace, saying why", () => {
    const actions = makeActions();
    const { result } = renderHook(() => useVisualActions(CODE, actions));
    act(() => result.current.onAction(action("submit", { values: "nope" })));
    act(() => result.current.onAction(action("openFile", { path: "../secret" })));
    expect(actions.submitForm).not.toHaveBeenCalled();
    expect(actions.openFile).not.toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledTimes(2);
    expect(toasts.error).toHaveBeenLastCalledWith(expect.stringContaining("../secret"));

    act(() => result.current.onAction(action("openFile", { path: "/repo/src/a.ts", line: 4 })));
    expect(actions.openFile).toHaveBeenCalledWith("src/a.ts", 4, undefined);
  });

  it("acts only inside a conversation", () => {
    const { result } = renderHook(() => useVisualActions(CODE, null));
    act(() => result.current.onAction(action("submit", { values: {} })));
    expect(toasts.error).toHaveBeenCalledWith("This works only inside a conversation.");
  });
});
