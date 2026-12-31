import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import {
  ConversationUiActionsContext,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import GenerativeUiFence from "@/components/generative-ui/GenerativeUiFence";
import {
  syncScopeSubmissions,
  useGenerativeUiStore,
  widgetHash,
  type WidgetSubmission,
} from "@/lib/generative-ui/ui-state-store";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { error: toastError, success: vi.fn() } }));

afterEach(() => {
  useGenerativeUiStore.setState({ widgets: {}, submissions: {} });
  toastError.mockReset();
});

function decisionSpec(): string {
  return JSON.stringify({
    root: "main",
    state: { engine: "sqlite" },
    elements: {
      main: { type: "Card", props: { title: "Pick" }, children: ["grid", "file", "run", "send"] },
      grid: { type: "Grid", props: { columns: 2 }, children: ["sqlite", "postgres"] },
      sqlite: {
        type: "OptionCard",
        props: { value: "sqlite", title: "SQLite", selected: { $bindState: "/engine" } },
        children: [],
      },
      postgres: {
        type: "OptionCard",
        props: {
          value: "postgres",
          title: "Postgres",
          pros: ["Concurrent writes"],
          selected: { $bindState: "/engine" },
        },
        children: [],
      },
      file: { type: "FileRef", props: { path: "src/db.ts", line: 3 }, children: [] },
      run: {
        type: "Button",
        props: { label: "Run tests", variant: "outline" },
        on: { press: { action: "sendToTerminal", params: { command: "pnpm test" } } },
        children: [],
      },
      send: {
        type: "Button",
        props: { label: "Confirm" },
        on: { press: { action: "submit" } },
        children: [],
      },
    },
  });
}

function makeActions(overrides: Partial<ConversationUiActions> = {}): ConversationUiActions {
  return {
    scope: "ws-feature-1",
    workspaceRoot: "/repo",
    submitForm: vi.fn(() => Promise.resolve()),
    openFile: vi.fn(),
    runInTerminal: vi.fn(),
    ...overrides,
  };
}

function renderFence(code: string, actions: ConversationUiActions | null, streaming = false) {
  return render(
    <ConversationUiActionsContext.Provider value={actions}>
      <GenerativeUiFence code={code} streaming={streaming} />
    </ConversationUiActionsContext.Provider>,
  );
}

/** The service's echo of the answer, as `AgentSession` mirrors it in. */
function echo(
  code: string,
  state: Record<string, unknown>,
  delivery: WidgetSubmission["delivery"],
) {
  act(() =>
    syncScopeSubmissions(
      "ws-feature-1",
      new Map([
        [
          widgetHash(code),
          {
            messageUuid: "m-1",
            button: null,
            state,
            sentAt: "2026-12-05 10:00:00",
            delivery,
            attempt: 0,
          },
        ],
      ]),
    ),
  );
}

describe("GenerativeUiFence", () => {
  it("sends the state at once and stays locked on the values sent", async () => {
    const actions = makeActions();
    const code = decisionSpec();
    renderFence(code, actions);
    fireEvent.click(screen.getByRole("button", { name: /Postgres/ }));
    expect(screen.getByRole("button", { name: /Postgres/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(actions.submitForm).toHaveBeenCalledTimes(1));
    expect(actions.submitForm).toHaveBeenCalledWith({
      widget: widgetHash(code),
      button: null,
      state: { engine: "postgres" },
    });
    // Locked from the press: no second answer while the first is on its way.
    await screen.findByText("Sending…");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();

    echo(code, { engine: "postgres" }, "sent");
    expect(await screen.findByText(/Sent to the agent at/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /SQLite/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Postgres/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("shows the transcript's answer, not this device's draft, once sent", () => {
    const code = decisionSpec();
    echo(code, { engine: "postgres" }, "sent");
    renderFence(code, makeActions());
    expect(screen.getByRole("button", { name: /Postgres/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
  });

  it("unlocks with the error when the send fails", async () => {
    const actions = makeActions({
      submitForm: vi.fn(() => Promise.reject(new Error("socket closed"))),
    });
    renderFence(decisionSpec(), actions);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("Not sent: socket closed");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
  });

  it("unlocks a pressed widget whose answer echoes back refused", async () => {
    const code = decisionSpec();
    // The real send: the service echoes the answer (here as refused) before it settles.
    const actions = makeActions({
      submitForm: vi.fn(async () => echo(code, { engine: "sqlite" }, "failed")),
    });
    renderFence(code, actions);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText(/did not receive these answers/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled());
  });

  it("unlocks when the agent did not receive the answer", async () => {
    const code = decisionSpec();
    renderFence(code, makeActions());
    echo(code, { engine: "sqlite" }, "failed");
    expect(await screen.findByText(/did not receive these answers/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
  });

  it("keeps what the user chose when the row remounts", () => {
    const actions = makeActions();
    const first = renderFence(decisionSpec(), actions);
    fireEvent.click(screen.getByRole("button", { name: /Postgres/ }));
    first.unmount();
    renderFence(decisionSpec(), actions);
    expect(screen.getByRole("button", { name: /Postgres/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("asks before writing a command to the terminal", async () => {
    const actions = makeActions();
    renderFence(decisionSpec(), actions);
    fireEvent.click(screen.getByRole("button", { name: "Run tests" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("pnpm test");
    expect(actions.runInTerminal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Run in terminal" }));
    expect(actions.runInTerminal).toHaveBeenCalledWith("pnpm test", true);
  });

  it("opens workspace files and refuses paths outside the workspace", async () => {
    const actions = makeActions();
    const outside = JSON.stringify({
      root: "f",
      elements: { f: { type: "FileRef", props: { path: "../../etc/passwd" }, children: [] } },
    });
    renderFence(decisionSpec(), actions);
    fireEvent.click(screen.getByRole("button", { name: "src/db.ts:3" }));
    await waitFor(() => expect(actions.openFile).toHaveBeenCalledWith("src/db.ts", 3, undefined));

    renderFence(outside, actions);
    fireEvent.click(screen.getByRole("button", { name: "../../etc/passwd" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(actions.openFile).toHaveBeenCalledTimes(1);
  });

  it("names the pressed button when there are several", async () => {
    const actions = makeActions();
    const spec = JSON.stringify({
      root: "s",
      state: { note: "ok" },
      elements: {
        s: { type: "Stack", props: {}, children: ["yes", "no"] },
        yes: {
          type: "Button",
          props: { label: "Approve" },
          on: { press: { action: "submit", params: { button: "approve" } } },
          children: [],
        },
        no: {
          type: "Button",
          props: { label: "Reject" },
          on: { press: { action: "submit", params: { button: "reject" } } },
          children: [],
        },
      },
    });
    renderFence(spec, actions);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() =>
      expect(actions.submitForm).toHaveBeenCalledWith(
        expect.objectContaining({ button: "reject", state: { note: "ok" } }),
      ),
    );
  });

  it("renders a streaming spec read-only", () => {
    const source = decisionSpec();
    renderFence(source.slice(0, source.indexOf('"file":{')), makeActions(), true);
    expect(screen.getByRole("button", { name: /SQLite/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
  });

  it("shows bad elements in place and keeps the rest", () => {
    const spec = JSON.stringify({
      root: "s",
      elements: {
        s: { type: "Stack", props: {}, children: ["bad", "unknown", "inherited", "ok"] },
        bad: { type: "Progress", props: { value: 400 }, children: [] },
        unknown: { type: "Marquee", props: {}, children: [] },
        inherited: { type: "toString", props: {}, children: [] },
        ok: { type: "Text", props: { text: "still here" }, children: [] },
      },
    });
    renderFence(spec, makeActions());
    expect(screen.getByText("still here")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(3);
  });

  it("refuses to draw repeats that expand past the element budget", () => {
    const hundred = Array.from({ length: 100 }, (_, index) => index);
    const spec = JSON.stringify({
      root: "rows",
      state: { rows: hundred, cells: hundred },
      elements: {
        rows: { type: "Stack", props: {}, repeat: { statePath: "/rows" }, children: ["row"] },
        row: { type: "Stack", props: {}, repeat: { statePath: "/cells" }, children: ["cell"] },
        cell: { type: "Text", props: { text: "cell" }, children: [] },
      },
    });
    renderFence(spec, makeActions());
    expect(screen.getByRole("alert")).toHaveTextContent(/more than 2000 elements/);
    expect(screen.queryByText("cell")).not.toBeInTheDocument();
  });

  it("shows why an unreadable spec failed, beside its source", () => {
    renderFence('{"root": "x", "elements": ', makeActions());
    expect(screen.getByRole("alert")).toHaveTextContent(/Invalid JSON/);
    expect(document.querySelector("[data-code-block]")).not.toBeNull();
  });

  it("runs actions only inside a conversation", async () => {
    renderFence(decisionSpec(), null);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.queryByText("Sending…")).not.toBeInTheDocument();
  });

  it("renders inline without visual chrome controls, strips root Card frame, and keeps nested Card frames", () => {
    const rootCardSpec = JSON.stringify({
      root: "rootCard",
      elements: {
        rootCard: { type: "Card", props: { title: "Root" }, children: ["innerCard"] },
        innerCard: { type: "Card", props: { title: "Nested" }, children: [] },
      },
    });
    const { container, unmount } = renderFence(rootCardSpec, makeActions());
    expect(screen.queryByRole("button", { name: "View source" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy source" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Full screen" })).not.toBeInTheDocument();
    expect(container.querySelector("[data-visual]")).toBeNull();
    expect(container.querySelector("[data-cadencr-ui]")?.className).toContain("my-7");

    const rootSection = screen.getByRole("heading", { name: "Root" }).closest("section");
    const nestedSection = screen.getByRole("heading", { name: "Nested" }).closest("section");
    expect(rootSection).not.toHaveClass("border", "border-border", "p-3", "rounded-md");
    expect(nestedSection).toHaveClass("border", "border-border", "p-3", "rounded-md");
    unmount();

    const stackSpec = JSON.stringify({
      root: "stack",
      elements: {
        stack: { type: "Stack", props: {}, children: ["grid"] },
        grid: { type: "Grid", props: { columns: 2 }, children: ["stackCard"] },
        stackCard: { type: "Card", props: { title: "In Grid" }, children: [] },
      },
    });
    const { container: bareContainer } = render(
      <ConversationUiActionsContext.Provider value={makeActions()}>
        <GenerativeUiFence code={stackSpec} variant="bare" />
      </ConversationUiActionsContext.Provider>,
    );
    expect(bareContainer.querySelector("[data-cadencr-ui]")).not.toHaveClass("my-7");
    const gridCard = screen.getByRole("heading", { name: "In Grid" }).closest("section");
    expect(gridCard).toHaveClass("border", "border-border", "p-3", "rounded-md");
  });

  it("renders streaming empty state without visual chrome controls", () => {
    const { container } = renderFence("{", makeActions(), true);
    expect(screen.getByText("Writing interactive UI…")).toBeInTheDocument();
    expect(container.querySelector("[data-visual]")).toBeNull();
    expect(screen.queryByRole("button", { name: "View source" })).not.toBeInTheDocument();
  });

  it("defaults UiButton to sm (h-8), keeps size='md' at sm (h-8), and maps size='sm' to xs (h-6)", () => {
    const spec = JSON.stringify({
      root: "s",
      elements: {
        s: { type: "Stack", props: {}, children: ["defaultBtn", "mdBtn", "compactBtn"] },
        defaultBtn: { type: "Button", props: { label: "Confirm" }, children: [] },
        mdBtn: { type: "Button", props: { label: "Medium", size: "md" }, children: [] },
        compactBtn: { type: "Button", props: { label: "Tiny", size: "sm" }, children: [] },
      },
    });
    renderFence(spec, makeActions());
    const defaultBtn = screen.getByRole("button", { name: "Confirm" });
    const mdBtn = screen.getByRole("button", { name: "Medium" });
    const compactBtn = screen.getByRole("button", { name: "Tiny" });
    expect(defaultBtn).toHaveAttribute("data-size", "sm");
    expect(defaultBtn.className).toContain("h-8");
    expect(mdBtn).toHaveAttribute("data-size", "sm");
    expect(mdBtn.className).toContain("h-8");
    expect(compactBtn).toHaveAttribute("data-size", "xs");
    expect(compactBtn.className).toContain("h-6");
  });
});
