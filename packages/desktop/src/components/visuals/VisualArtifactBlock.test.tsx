import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@/test-utils";
import type { useGetVisualVersion } from "@/api/generated";
import { AgentBlock } from "@/components/AgentBlock";
import { AgentSessionProvider } from "@/components/agent-session/agent-session-context";
import {
  ConversationUiActionsContext,
  useConversationUiActions,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import {
  useVisualCarrierIndex,
  VisualCarrierIndexProvider,
} from "@/components/visuals/visual-carrier-index";
import { buildToolResultMap } from "@/lib/tool-results";
import { useSessionStatusStore } from "@/stores/session-status-store";
import type { AgentBlockData } from "@/types/agent-block";

type VersionQuery = ReturnType<typeof useGetVisualVersion>;

const versionQuery = vi.hoisted(() =>
  vi.fn<(visualId: number, version: number) => Partial<VersionQuery>>(),
);

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetVisualVersion: (visualId: number, version: number) => versionQuery(visualId, version),
}));

// The sandbox frame is not under test: the stand-in shows the HTML it got and
// whether it can open the conversation's files.
vi.mock("@/components/visuals/HtmlVisual", () => ({
  default: function HtmlVisualStub({ code }: { code: string }): ReactElement {
    const actions = useConversationUiActions();
    return (
      <div data-testid="html-visual" data-actions={actions ? "conversation" : "none"}>
        {code}
      </div>
    );
  },
}));

const CREATE = "mcp__cadencr-project__project_visual_create";
const EDIT = "mcp__cadencr-project__project_visual_edit";
const HTML = '<div class="card">Revenue</div>';

const ACTIONS: ConversationUiActions = {
  scope: "ws-feature-1",
  workspaceRoot: "/repo",
  submitForm: () => Promise.resolve(),
  openFile: () => {},
  runInTerminal: null,
};

function call(id: string, toolName = CREATE, extra: Partial<AgentBlockData> = {}): AgentBlockData {
  return {
    id,
    type: "tool_call",
    content: "",
    toolName,
    toolUseId: `tu-${id}`,
    toolArgs: JSON.stringify({ title: "Revenue", html: HTML }),
    ...extra,
  };
}

function answer(of: AgentBlockData, text: string, isError = false): AgentBlockData {
  return {
    id: `result-${of.id}`,
    type: "tool_result",
    content: JSON.stringify([{ type: "text", text }]),
    isError,
    toolUseId: of.toolUseId,
    sourceToolName: of.toolName,
  };
}

function made(of: AgentBlockData, version: number, visualId = 7): AgentBlockData {
  return answer(
    of,
    JSON.stringify({ visual_id: visualId, version, title: "Revenue", bytes: 31, next: "" }),
  );
}

function loaded(html = HTML): Partial<VersionQuery> {
  return { data: { visual_id: 7, version: 1, title: "Revenue", html, created_at: "" } };
}

function renderCall(block: AgentBlockData, results: AgentBlockData[] = []) {
  return render(
    <ConversationUiActionsContext.Provider value={ACTIONS}>
      <AgentBlock block={block} toolResultMap={buildToolResultMap(results)} />
    </ConversationUiActionsContext.Provider>,
  );
}

beforeEach(() => {
  versionQuery.mockReset();
  versionQuery.mockReturnValue(loaded());
  useSessionStatusStore.setState({ bySession: {} });
});

describe("VisualArtifactBlock", () => {
  it("holds the visual's place while the agent writes it, as a streaming fence does", () => {
    renderCall(call("v1"));
    expect(screen.getByRole("status")).toHaveTextContent("Writing visual…");
    expect(versionQuery).not.toHaveBeenCalled();
  });

  it("shows an unanswered call of a conversation at rest as an ordinary tool line", () => {
    render(
      <AgentSessionProvider
        value={{
          wsSessionId: "ws-feature-1",
          featureId: 1,
          sendPrompt: () => {},
          openModelPicker: () => {},
        }}
      >
        <AgentBlock block={call("v1")} toolResultMap={new Map()} />
      </AgentSessionProvider>,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Creating visual")).toBeInTheDocument();
  });

  it("draws the version the result names with the fence's renderer", async () => {
    const create = call("v1");
    renderCall(create, [made(create, 1)]);
    expect(await screen.findByTestId("html-visual")).toHaveTextContent(HTML);
    expect(versionQuery).toHaveBeenCalledWith(7, 1);
  });

  it("says it is loading while the version is fetched", () => {
    versionQuery.mockReturnValue({ data: undefined, isError: false });
    const create = call("v1");
    renderCall(create, [made(create, 1)]);
    expect(screen.getByRole("status")).toHaveTextContent("Loading visual…");
  });

  it("says why when the version could not be fetched", () => {
    versionQuery.mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error("Visual 7 has no version 1"),
    } as Partial<VersionQuery>);
    const create = call("v1");
    renderCall(create, [made(create, 1)]);
    expect(screen.getByRole("alert")).toHaveTextContent("Visual 7 has no version 1");
  });

  it("draws a failed call as the plain MCP line any failed MCP call draws", () => {
    const edit = call("v2", EDIT);
    const { container } = renderCall(edit, [
      answer(edit, "old_text matches 2 places; add context", true),
    ]);
    expect(screen.getByText("project")).toBeInTheDocument();
    expect(screen.getByText("Editing visual")).toBeInTheDocument();
    expect(screen.getByText("Revenue")).toBeInTheDocument();
    expect(screen.queryByText("old_text matches 2 places; add context")).toBeNull();
    expect(container.querySelector("[data-tool-failed]")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByTestId("html-visual")).toBeNull();
    expect(versionQuery).not.toHaveBeenCalled();
  });

  it("draws a truncated call as its visual, not as a cut preview of its arguments", async () => {
    const create = call("v1", CREATE, {
      truncatedContent: true,
      toolArgs: '{"title":"Revenue","html":"<div',
      content: '{"title":"Revenue","html":"<div',
    });
    renderCall(create, [made(create, 1)]);
    expect(await screen.findByTestId("html-visual")).toHaveTextContent(HTML);
    expect(screen.queryByText(/Truncated/)).toBeNull();
  });

  it("stays the visual whatever the verbosity mode folds", async () => {
    const create = call("v1");
    render(
      <AgentBlock
        block={create}
        toolResultMap={buildToolResultMap([made(create, 1)])}
        verbosityMode="collapsed"
        isCollapsedByPolicy
      />,
    );
    expect(await screen.findByTestId("html-visual")).toBeInTheDocument();
  });

  it("opens the conversation's files from a top-level visual only", async () => {
    const top = call("v1");
    const { unmount } = renderCall(top, [made(top, 1)]);
    expect(await screen.findByTestId("html-visual")).toHaveAttribute(
      "data-actions",
      "conversation",
    );
    unmount();

    const nested = call("v2", CREATE, { parentToolUseId: "task-1" });
    renderCall(nested, [made(nested, 1)]);
    expect(await screen.findByTestId("html-visual")).toHaveAttribute("data-actions", "none");
  });
});

describe("superseded visual versions", () => {
  it("folds a replaced version to one line that opens and closes", async () => {
    const create = call("v1");
    const { user } = render(
      <VisualCarrierIndexProvider value={new Map([["tu-v1", "superseded"]])}>
        <AgentBlock block={create} toolResultMap={buildToolResultMap([made(create, 1)])} />
      </VisualCarrierIndexProvider>,
    );
    const toggle = screen.getByRole("button", { name: "Show" });
    expect(screen.getByText("Revenue")).toBeInTheDocument();
    expect(screen.getByText("v1")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // An unopened version fetches nothing.
    expect(versionQuery).not.toHaveBeenCalled();

    await user.click(toggle);
    expect(await screen.findByTestId("html-visual")).toHaveTextContent(HTML);
    expect(screen.getByRole("button", { name: "Hide" })).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByTestId("html-visual")).toBeNull();
    expect(screen.getByRole("button", { name: "Show" })).toHaveAttribute("aria-expanded", "false");
  });

  it("toggles from the keyboard", async () => {
    const create = call("v1");
    const { user } = render(
      <VisualCarrierIndexProvider value={new Map([["tu-v1", "superseded"]])}>
        <AgentBlock block={create} toolResultMap={buildToolResultMap([made(create, 1)])} />
      </VisualCarrierIndexProvider>,
    );
    await user.tab();
    expect(screen.getByRole("button", { name: "Show" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByTestId("html-visual")).toBeInTheDocument();
  });

  /** The stream's own wiring: the index from its blocks, provided to its rows. */
  function Stream({ blocks }: { blocks: AgentBlockData[] }): ReactElement {
    const results = buildToolResultMap(blocks);
    const visuals = useVisualCarrierIndex(blocks, results);
    return (
      <VisualCarrierIndexProvider value={visuals}>
        {blocks
          .filter((block) => block.type === "tool_call")
          .map((block) => (
            <div key={block.id} data-testid={`row-${block.id}`}>
              <AgentBlock block={block} toolResultMap={results} />
            </div>
          ))}
      </VisualCarrierIndexProvider>
    );
  }

  it("folds an earlier version only once a later one succeeded", async () => {
    const v1 = call("v1");
    const v2 = call("v2", EDIT);
    const { rerender } = render(<Stream blocks={[v1, made(v1, 1), v2]} />);
    // The edit is still running: the first version stays whole.
    expect(await screen.findByTestId("html-visual")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();

    rerender(<Stream blocks={[v1, made(v1, 1), v2, answer(v2, "no match", true)]} />);
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();

    versionQuery.mockReturnValue(loaded("<p>v2</p>"));
    rerender(<Stream blocks={[v1, made(v1, 1), v2, made(v2, 2)]} />);
    expect(screen.getByTestId("row-v1")).toHaveTextContent("Revenue");
    expect(screen.getByRole("button", { name: "Show" })).toBeInTheDocument();
    expect(await screen.findByTestId("html-visual")).toHaveTextContent("<p>v2</p>");
  });

  it("keeps the index's identity while the stream rebuilds with the same versions", () => {
    const v1 = call("v1");
    const v2 = call("v2", EDIT);
    const first = [v1, made(v1, 1), v2, made(v2, 2)];
    const { result, rerender } = renderHook(
      ({ blocks }: { blocks: AgentBlockData[] }) =>
        useVisualCarrierIndex(blocks, buildToolResultMap(blocks)),
      { initialProps: { blocks: first } },
    );
    const index = result.current;
    expect(index.get("tu-v1")).toBe("superseded");

    act(() => rerender({ blocks: [...first, { id: "t", type: "text", content: "more" }] }));
    expect(result.current).toBe(index);
  });
});
