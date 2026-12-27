import { forwardRef, useImperativeHandle, useRef, type ComponentType, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import {
  PROJECT_MCP_ENABLED_SETTING_KEY,
  WORKSPACE_MCP_ENABLED_SETTING_KEY,
} from "@/lib/mcp-settings";
import { renderWithQueries, seedQuery, unsetSettings } from "@/test-fixtures/render-with-queries";
import { act, fireEvent, screen, within } from "@/test-utils";
import { ComposerContextProvider, type ComposerContextValue } from "./ComposerContext";
import { QueueRail } from "./QueueRail";

const render = renderWithQueries(
  unsetSettings(WORKSPACE_MCP_ENABLED_SETTING_KEY, PROJECT_MCP_ENABLED_SETTING_KEY),
  (client) => seedQuery(client, ["conversation-project", 45], null),
);

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeature: () => ({
    data: {
      id: 45,
      project_id: 6,
      title: "Release checklist",
      runtime_provider: null,
    },
    isError: false,
    isLoading: false,
  }),
}));

const agentMessage = {
  id: 3,
  session_id: 9,
  content: "Review my branch when you are done",
  status: "pending",
  created_at: "",
  origin: {
    originKind: "session_generated",
    sourceSessionId: 12,
    sourceFeatureId: 45,
  },
};

const queue = {
  available: true,
  busy: false,
  items: [
    {
      id: 1,
      session_id: 9,
      content: "Then run the tests",
      status: "pending",
      created_at: "",
    },
    {
      id: 2,
      session_id: 9,
      content: "Open a PR",
      status: "error",
      error: "agent offline",
      created_at: "",
    },
    agentMessage,
  ],
  enqueue: vi.fn(),
  update: vi.fn(() => Promise.resolve(true)),
  remove: vi.fn(() => Promise.resolve()),
  sendNow: vi.fn(() => Promise.resolve()),
};
// jsdom types nothing into Lexical: the real editor, its handle kept to write in it.
let editor: PromptEditorHandle | null = null;
vi.mock("@/components/prompt-editor/PromptEditor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/prompt-editor/PromptEditor")>();
  const Actual = actual.PromptEditor as unknown as ComponentType<
    Record<string, unknown> & { ref: Ref<PromptEditorHandle> }
  >;
  return {
    ...actual,
    PromptEditor: forwardRef<PromptEditorHandle, Record<string, unknown>>(
      function RecordingPromptEditor(props, ref) {
        const inner = useRef<PromptEditorHandle>(null);
        useImperativeHandle(ref, () => {
          if (!inner.current) throw new Error("editor not mounted");
          editor = inner.current;
          return inner.current;
        });
        return <Actual ref={inner} {...props} />;
      },
    ),
  };
});
vi.mock("./usePromptQueue", () => ({ usePromptQueue: () => queue }));

const editField = () =>
  within(screen.getByRole("group", { name: "Edit queued message" })).getByRole("textbox");
async function write(text: string): Promise<void> {
  await act(async () => editor?.setText(text));
}

beforeEach(() => {
  queue.update.mockClear();
  queue.items[0].content = "Then run the tests";
});

function renderRail(isRunning: boolean) {
  const value = {
    queueTarget: { kind: "local", sessionId: 9 },
    isRunning,
  } as unknown as ComposerContextValue;
  return render(
    <ComposerContextProvider value={value}>
      <QueueRail />
    </ComposerContextProvider>,
  );
}

describe("QueueRail", () => {
  it("lists queued prompts with when they go out, and surfaces a failed delivery", () => {
    renderRail(true);
    expect(screen.getByRole("region", { name: "Queued messages" })).toHaveTextContent(
      "Sends when the agent finishes this turn",
    );
    expect(screen.getByText("Then run the tests")).toBeInTheDocument();
    expect(screen.getByText(/Not delivered: agent offline/)).toBeInTheDocument();
  });

  it("sends now, removes, and edits a queued prompt", async () => {
    const { user } = renderRail(false);
    expect(screen.getByText(/Held: sends after the next turn/)).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Send now" })[0]);
    expect(queue.sendNow).toHaveBeenCalledWith(1);
    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    expect(queue.remove).toHaveBeenCalledWith(1);
    await user.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    await write("Run the unit tests");
    fireEvent.keyDown(editField(), { key: "Enter" });
    expect(queue.update).toHaveBeenCalledWith(1, "Run the unit tests");
  });

  it("lists a message another conversation's agent queued under its sender, editable", async () => {
    const { user } = renderRail(true);
    const row = screen.getByText("Review my branch when you are done").closest("li");
    if (!row) throw new Error("agent message row missing");
    expect(row).toHaveTextContent("Release checklist");
    await user.click(within(row).getByRole("button", { name: "Send now" }));
    expect(queue.sendNow).toHaveBeenCalledWith(3);
    await user.click(within(row).getByRole("button", { name: "Remove" }));
    expect(queue.remove).toHaveBeenCalledWith(3);
    await user.click(within(row).getByRole("button", { name: "Edit" }));
    await write("Review my branch when you are done first");
    fireEvent.keyDown(editField(), { key: "Enter" });
    expect(queue.update).toHaveBeenCalledWith(3, "Review my branch when you are done first");
  });

  it("shows references by name and saves the text they stand for", async () => {
    const prompt =
      "/ping read @src/lib/a.ts like [@@qa / Old work](cadencr-conversation:feature/45)";
    queue.items[0].content = prompt;
    const { user } = renderRail(true);
    const line = screen.getByTitle("/ping read a.ts like Old work");
    expect(line).toHaveTextContent("ping read a.ts like Old work");
    await user.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    expect(editField()).not.toHaveTextContent("cadencr-conversation");
    fireEvent.keyDown(editField(), { key: "Enter" });
    expect(queue.update).toHaveBeenCalledWith(1, prompt);
  });

  it("cancels an edit on Esc without saving, and refuses an empty message", async () => {
    const { user } = renderRail(true);
    await user.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    await write("");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.keyDown(editField(), { key: "Enter" });
    fireEvent.keyDown(editField(), { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Edit queued message" })).toBeNull();
    expect(screen.getByText("Then run the tests")).toBeInTheDocument();
    expect(queue.update).not.toHaveBeenCalled();
  });
});
