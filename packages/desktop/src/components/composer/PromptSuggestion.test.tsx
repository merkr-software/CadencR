import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getGetQuotaPauseQueryKey,
  getListSessionPromptQueueQueryKey,
  type QueuedPrompt,
  type QuotaPause,
} from "@/api/generated";
import { AgentPromptBar } from "@/components/AgentPromptBar";
import type { AgentPromptBarProps } from "@/components/agent-prompt-bar-types";
import { PLATFORM_IS_MAC } from "@/lib/shortcuts/format";
import { composerKeyFor, useComposerContextStore } from "@/stores/composer-context-store";
import { PROMPT_SUGGESTIONS_SETTING_KEY } from "./usePromptSuggestion";
import { createSessionEntry } from "@/stores/ws-session-types";
import { useWsSessionStore } from "@/stores/ws-session-store";
import {
  noVirtualSkills,
  renderWithQueries,
  seedQuery,
  seedWorkspaceSetting,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";
import { act, createTestQueryClient, fireEvent, screen, waitFor } from "@/test-utils";
import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";

const saveDraft = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/usePromptDraft", () => ({
  usePromptDraft: () => ({ saveDraft, initialDraft: null, draftFeatureId: null }),
}));
const useIsTouchDevice = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/hooks/useIsTouchDevice", () => ({ useIsTouchDevice }));

const render = renderWithQueries(
  noVirtualSkills,
  unsetSettings(
    "composer_context_meter_display",
    WORKSPACE_MCP_ENABLED_SETTING_KEY,
    PROJECT_MCP_ENABLED_SETTING_KEY,
  ),
);

const SUGGESTION = "run the tests\nand commit";
const UNDO = { key: "z", code: "KeyZ", [PLATFORM_IS_MAC ? "metaKey" : "ctrlKey"]: true };
const ACCEPT = { name: "Use the suggested message" };

function suggest(wsSessionId: string, text: string | null = SUGGESTION): void {
  useWsSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [wsSessionId]: { ...createSessionEntry(), isConnected: true, promptSuggestion: text },
    },
  }));
}

interface Setup {
  setting?: string | null;
  queue?: Partial<QueuedPrompt>[];
  pause?: QuotaPause | null;
  props?: Partial<AgentPromptBarProps>;
}

function setup({ setting = "true", queue = [], pause = null, props }: Setup = {}) {
  const queryClient = createTestQueryClient();
  seedWorkspaceSetting(PROMPT_SUGGESTIONS_SETTING_KEY, setting)(queryClient);
  for (const id of [7, 8]) {
    seedQuery(queryClient, getListSessionPromptQueueQueryKey(id), id === 7 ? queue : []);
    seedQuery(queryClient, getGetQuotaPauseQueryKey(id), id === 7 ? pause : null);
  }
  const onSend = vi.fn();
  const bar = (id: number, more?: Partial<AgentPromptBarProps>) => (
    <AgentPromptBar
      onSend={onSend}
      onStop={vi.fn()}
      status="idle"
      featureId={id}
      sessionId={id}
      wsSessionId={`ws-feature-${id}`}
      {...more}
    />
  );
  const view = render(<Panes panes={[bar(7, props)]} />, { queryClient });
  return {
    onSend,
    split: () => view.rerender(<Panes panes={[bar(7), bar(8)]} />),
  };
}

/** Keeps the first pane mounted while another opens beside it. */
function Panes({ panes }: { panes: React.ReactElement[] }) {
  return panes.map((pane, index) => <div key={index}>{pane}</div>);
}

const accepts = () => screen.queryAllByRole("button", ACCEPT);
const prompt = () => screen.getAllByRole("textbox", { name: "Message to the agent" })[0];

beforeEach(() => {
  rejectApiRequests();
  saveDraft.mockClear();
  useIsTouchDevice.mockReturnValue(false);
  useWsSessionStore.setState({ sessions: {} });
  localStorage.clear();
  useComposerContextStore.setState({ items: {} });
});

describe("the suggested next message", () => {
  it("shows in the empty composer and says how to use it, saving nothing", async () => {
    suggest("ws-feature-7");
    const { onSend } = setup();
    expect(screen.getByRole("button", ACCEPT)).toHaveTextContent("Tab");
    expect(document.querySelector("[data-prompt-placeholder]")).toHaveTextContent(
      "run the tests and commit",
    );
    expect(prompt()).toHaveAccessibleDescription(/Suggested message: run the tests.*Press Tab/s);
    fireEvent.keyDown(prompt(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it("becomes an ordinary draft once accepted", async () => {
    suggest("ws-feature-7");
    const { onSend } = setup();
    await act(async () => void fireEvent.keyDown(prompt(), { key: "Tab" }));
    expect(prompt()).toHaveTextContent("run the tests");
    expect(saveDraft).toHaveBeenCalledWith(SUGGESTION);
    expect(onSend).not.toHaveBeenCalled();
    expect(accepts()).toHaveLength(0);
    await act(async () => void fireEvent.keyDown(prompt(), { key: "Enter" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(SUGGESTION, undefined));
  });

  it("can be undone in a composer nobody typed in yet, without taking the focus", async () => {
    suggest("ws-feature-7", null);
    setup();
    await act(async () => suggest("ws-feature-7"));
    expect(document.body).toHaveFocus();
    await act(async () => void fireEvent.click(screen.getByRole("button", ACCEPT)));
    expect(prompt()).toHaveTextContent("run the tests");
    await act(async () => void fireEvent.keyDown(prompt(), UNDO));
    expect(prompt()).toHaveTextContent("");
    expect(accepts()).toHaveLength(1);
  });

  it("offers a button where there is no Tab key, and leaves the keyboard closed", async () => {
    useIsTouchDevice.mockReturnValue(true);
    suggest("ws-feature-7");
    setup();
    const button = screen.getByRole("button", ACCEPT);
    expect(button).toHaveTextContent("Use");
    await act(async () => void fireEvent.click(button));
    expect(prompt()).toHaveTextContent("run the tests");
    expect(prompt()).not.toHaveFocus();
  });

  it.each<[string, Setup]>([
    ["the setting is off", { setting: "false" }],
    ["the setting was never set", { setting: null }],
    ["a message waits in the queue", { queue: [{ id: 1, status: "pending", content: "x" }] }],
    ["a usage limit stopped the conversation", { pause: {} as QuotaPause }],
    ["the agent works", { props: { status: "agent" } }],
    ["the agent asks something", { props: { status: "question" } }],
    ["the composer is disabled", { props: { disabled: true } }],
  ])("stays away when %s", (_, options) => {
    suggest("ws-feature-7");
    setup(options);
    expect(accepts()).toHaveLength(0);
  });

  it("stays away from a composer that carries context, and from a shell command", async () => {
    suggest("ws-feature-7");
    setup();
    expect(accepts()).toHaveLength(1);
    act(() =>
      useComposerContextStore.getState().add(composerKeyFor(7), {
        kind: "pasted",
        label: "Pasted text",
        detail: "2 lines",
        content: "a\nb",
      }),
    );
    expect(accepts()).toHaveLength(0);
    act(() => useComposerContextStore.getState().clear(composerKeyFor(7)));
    expect(accepts()).toHaveLength(1);
    act(() => suggest("ws-feature-7", "!rm -rf build"));
    expect(accepts()).toHaveLength(0);
  });

  it("shows only in the pane of its own conversation", () => {
    suggest("ws-feature-7");
    const { split } = setup();
    split();
    expect(screen.getAllByRole("textbox", { name: "Message to the agent" })).toHaveLength(2);
    expect(accepts()).toHaveLength(1);
    expect(prompt()).toHaveAccessibleDescription(/Suggested message/);
  });
});
