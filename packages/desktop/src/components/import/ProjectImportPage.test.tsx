import { http, HttpResponse } from "msw";
import { toast } from "@/lib/toast";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECKOUT_WORKTREE,
  fakeImportApi,
  importable,
  supported,
} from "@/test-fixtures/import-api";
import { render, screen, waitFor, within } from "@/test-utils";
import { server } from "@/test/msw-server";
import { useImportRunStore } from "@/stores/import-run-store";
import { ProjectImportPage } from "./ProjectImportPage";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

function open(overrides: Parameters<typeof fakeImportApi>[0]) {
  const { api, handlers } = fakeImportApi(overrides);
  server.use(...handlers);
  const onClose = vi.fn();
  const page = (visible: boolean) => (
    <ProjectImportPage projectId={1} visible={visible} onClose={onClose} />
  );
  return { api, onClose, page, ...render(page(true)) };
}

/** An agent's place in the list. Its content changes as it is read, the item itself stays. */
const agent = (name: string): Promise<HTMLElement> =>
  waitFor(() => {
    const cell = screen.getByText(name).closest("li");
    if (!cell) throw new Error(`${name} is not in the list of agents`);
    return cell;
  });
const row = (name: RegExp) => screen.getByRole("checkbox", { name });

const TWO_AGENTS = {
  providers: supported("claude_code", "codex_cli"),
  lists: {
    claude_code: [
      importable("c1", { title: "Fix the cart" }),
      importable("c2", { title: "Add a coupon", location: CHECKOUT_WORKTREE }),
      importable("c3", { title: "Known already", already_imported: true }),
    ],
    codex_cli: [importable("x1", { title: "Speed up the search", message_count: null })],
  },
};

describe("ProjectImportPage", () => {
  beforeEach(() => {
    navigate.mockClear();
    useImportRunStore.setState({ runs: {} });
  });

  it("says in words where each agent stands, and never confuses an error with no support", async () => {
    const { api, user } = open({
      providers: [
        ...supported("claude_code", "codex_cli"),
        { provider: "cursor", support: "unsupported", message: null },
        { provider: "antigravity", support: "error", message: "The plugin did not answer" },
      ],
      lists: { claude_code: [importable("c1")], codex_cli: [] },
    });
    const claude = await agent("Claude");
    expect(await within(claude).findByText("1 conversation")).toBeInTheDocument();
    expect(within(claude).getByRole("button", { pressed: false })).toBeInTheDocument();
    expect(await screen.findByText("No conversation found")).toBeInTheDocument();

    const cursor = await agent("Cursor");
    expect(cursor).toHaveTextContent("This plugin doesn't support importing conversations");
    expect(within(cursor).queryByRole("button")).not.toBeInTheDocument();

    const antigravity = await agent("Antigravity");
    expect(within(antigravity).getByRole("alert")).toHaveTextContent("The plugin did not answer");
    expect(antigravity).not.toHaveTextContent("support");
    api.providers = [...supported("claude_code", "codex_cli", "antigravity"), api.providers[2]];
    api.lists.antigravity = [importable("a1"), importable("a2")];
    await user.click(screen.getByRole("button", { name: "Retry Antigravity" }));
    expect(await within(await agent("Antigravity")).findByText("2 conversations")).toBeVisible();
  });

  it("reads each agent on its own: a slow one or a failed one holds up no other", async () => {
    const slow = Promise.withResolvers<ReturnType<typeof importable>[]>();
    const { api, user } = open({
      providers: supported("claude_code", "codex_cli", "antigravity"),
      lists: {
        claude_code: [importable("c1")],
        codex_cli: slow.promise,
        antigravity: "Unreadable",
      },
    });
    expect(await screen.findByRole("checkbox", { name: /Conversation c1/ })).toBeEnabled();
    expect(await agent("Codex")).toHaveTextContent("Looking for conversations…");
    expect(await within(await agent("Antigravity")).findByRole("alert")).toHaveTextContent(
      "Unreadable",
    );
    slow.resolve([importable("x1")]);
    expect(await screen.findByRole("checkbox", { name: /Conversation x1/ })).toBeEnabled();
    api.lists.antigravity = [];
    await user.click(screen.getByRole("button", { name: "Retry Antigravity" }));
    expect(
      await within(await agent("Antigravity")).findByText("No conversation found"),
    ).toBeVisible();
  });

  it("claims nothing is left only once every agent has been read", async () => {
    const slow = Promise.withResolvers<ReturnType<typeof importable>[]>();
    open({
      providers: supported("claude_code", "codex_cli"),
      lists: {
        claude_code: [importable("c1", { already_imported: true })],
        codex_cli: slow.promise,
      },
    });
    const claude = await agent("Claude");
    await within(claude).findByText("Everything is already imported");
    expect(screen.getAllByText("Everything is already imported")).toHaveLength(1);
    slow.resolve([]);
    await waitFor(() =>
      expect(screen.getAllByText("Everything is already imported")).toHaveLength(2),
    );
  });

  it("offers to try again when the agents cannot be listed", async () => {
    const { api, handlers } = fakeImportApi(TWO_AGENTS);
    server.use(...handlers);
    server.use(
      http.get(
        "*/api/imports/providers",
        () => HttpResponse.json({ error: "Service is starting" }, { status: 503 }),
        { once: true },
      ),
    );
    const { user } = render(<ProjectImportPage projectId={1} visible onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Service is starting");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await agent("Claude")).toBeInTheDocument();
    expect(api.started).toEqual([]);
  });

  it("groups by place, and hides what is already imported until asked", async () => {
    const { user } = open(TWO_AGENTS);
    expect(await screen.findByText("Speed up the search")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 4 }).map((title) => title.textContent)).toEqual([
      "Project folder",
      "feature/checkout",
    ]);
    // An unknown count is left out rather than shown as zero.
    expect(row(/Speed up the search/).closest("label")).not.toHaveTextContent("message");
    expect(screen.queryByText("Known already")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show 1 already imported" }));
    expect(row(/Known already/)).toBeDisabled();
    expect(row(/Known already/)).toBeChecked();
  });

  it("selects only what is visible, by agent, by text or by place", async () => {
    const { user } = open(TWO_AGENTS);
    await screen.findByText("Speed up the search");
    await user.click(within(await agent("Codex")).getByRole("button"));
    expect(screen.queryByText("Fix the cart")).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Select all (1)" }));
    await user.click(screen.getByRole("button", { name: "Show all agents" }));
    expect(row(/Speed up the search/)).toBeChecked();
    expect(row(/Fix the cart/)).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select all (3)" })).toBePartiallyChecked();

    await user.click(row(/Select all in feature\/checkout/));
    expect(row(/Add a coupon/)).toBeChecked();
    await user.type(screen.getByRole("searchbox"), "coupon");
    expect(screen.getByText("2 selected · 1 hidden by the filters")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "nothing like it");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(row(/Fix the cart/)).toBeInTheDocument();
  });

  it("walks the checkboxes with the arrow keys", async () => {
    const { user } = open(TWO_AGENTS);
    await screen.findByText("Speed up the search");
    row(/Select all in Project folder/).focus();
    await user.keyboard("{ArrowDown}");
    await user.keyboard(" ");
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    await user.keyboard("{ArrowUp}");
    expect(row(/Select all in Project folder/)).toHaveFocus();
  });

  it("runs one job per agent and tells one result, whose conversations open", async () => {
    const { api, user, onClose } = open({ ...TWO_AGENTS, skips: { c2: "worktree_missing" } });
    await screen.findByText("Speed up the search");
    await user.click(screen.getByRole("checkbox", { name: "Select all (3)" }));
    await user.click(screen.getByRole("button", { name: "Import 3 conversations" }));
    const summary = await screen.findByText(/2 conversations imported/);
    expect(summary).toHaveTextContent("1 not imported");
    expect(api.started).toEqual([
      { provider: "claude_code", sessionIds: ["c1", "c2"] },
      { provider: "codex_cli", sessionIds: ["x1"] },
    ]);
    expect(screen.getByText("Its worktree no longer exists")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Import/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open “Speed up the search”" }));
    expect(onClose).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalled();
  });

  it("keeps the other agents' result when one refuses, and retries that one alone", async () => {
    const { api, user } = open({ ...TWO_AGENTS, refusals: { codex_cli: "Sessions unreadable" } });
    await screen.findByText("Speed up the search");
    await user.click(row(/Select all in Project folder/));
    await user.click(screen.getByRole("button", { name: "Import 2 conversations" }));
    expect(
      await screen.findByText("Couldn't import from Codex: Sessions unreadable"),
    ).toBeVisible();
    expect(await screen.findByText(/1 conversation imported/)).toBeInTheDocument();
    api.refusals = {};
    await user.click(screen.getByRole("button", { name: "Retry Codex" }));
    expect(await screen.findByText(/2 conversations imported/)).toBeInTheDocument();
    expect(api.started.map(({ provider }) => provider)).toEqual(["claude_code", "codex_cli"]);
  });

  it("keeps a running import when the page goes, and says how it ended", async () => {
    const success = vi.spyOn(toast, "success");
    const { api, user, unmount, page } = open({ ...TWO_AGENTS, finishes: false });
    await screen.findByText("Fix the cart");
    await user.click(row(/Fix the cart/));
    await user.click(screen.getByRole("button", { name: "Import 1 conversation" }));
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    // Being imported: no longer offered.
    expect(screen.queryByRole("checkbox", { name: /Fix the cart/ })).not.toBeInTheDocument();
    unmount();
    api.finishes = true;
    await waitFor(
      () =>
        expect(success).toHaveBeenCalledWith("1 conversation imported", {
          scope: { projectId: 1 },
        }),
      { timeout: 3000 },
    );
    render(page(true));
    expect(await screen.findByText("1 conversation imported")).toBeInTheDocument();
    success.mockRestore();
  });
});
