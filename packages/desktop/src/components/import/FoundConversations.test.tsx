import { http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { useImportRunStore } from "@/stores/import-run-store";
import { fakeImportApi, importable, supported } from "@/test-fixtures/import-api";
import { render, screen, waitFor } from "@/test-utils";
import { server } from "@/test/msw-server";
import { FoundConversations } from "./FoundConversations";

function offer(overrides: Parameters<typeof fakeImportApi>[0]) {
  const { api, handlers } = fakeImportApi(overrides);
  server.use(...handlers);
  return { api, ...render(<FoundConversations projectId={1} />) };
}

describe("FoundConversations", () => {
  beforeEach(() => useImportRunStore.setState({ runs: {} }));

  it("stays away when the agents have nothing to import", async () => {
    let read = 0;
    const { container } = offer({
      providers: [
        ...supported("claude_code", "codex_cli"),
        { provider: "cursor", support: "unsupported", message: null },
        { provider: "antigravity", support: "error", message: "No answer" },
      ],
      lists: { claude_code: [importable("c1", { already_imported: true })], codex_cli: [] },
    });
    server.use(
      http.get("*/imports/:provider/conversations", () => {
        read += 1;
      }),
    );
    await waitFor(() => expect(read).toBe(2));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows what the first agents have while another is still read", async () => {
    const slow = Promise.withResolvers<ReturnType<typeof importable>[]>();
    offer({
      providers: supported("claude_code", "codex_cli"),
      lists: { claude_code: [importable("c1")], codex_cli: slow.promise },
    });
    expect(await screen.findByText("1 conversation found")).toBeInTheDocument();
    expect(screen.queryByText("Codex")).not.toBeInTheDocument();
    slow.resolve([importable("x1"), importable("x2")]);
    expect(await screen.findByText("3 conversations found")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Codex/ })).toBeChecked();
  });

  it("imports what is left ticked, only once asked", async () => {
    const { api, user } = offer({
      providers: supported("claude_code", "codex_cli"),
      lists: {
        claude_code: [importable("c1"), importable("c2")],
        codex_cli: [importable("x1")],
      },
    });
    await screen.findByText("3 conversations found");
    expect(api.started).toEqual([]);
    await user.click(screen.getByRole("checkbox", { name: /Codex/ }));
    await user.click(screen.getByRole("button", { name: "Choose Claude conversations" }));
    await user.click(screen.getByRole("checkbox", { name: /Conversation c2/ }));
    expect(screen.getByRole("checkbox", { name: /Claude 1 of 2/ })).toBePartiallyChecked();
    await user.click(screen.getByRole("button", { name: "Import 1 conversation" }));
    expect(await screen.findByText("1 conversation imported")).toBeInTheDocument();
    expect(api.started).toEqual([{ provider: "claude_code", sessionIds: ["c1"] }]);
  });

  it("cannot import an empty choice, and ticks an agent back whole", async () => {
    const { user } = offer({
      providers: supported("claude_code"),
      lists: { claude_code: [importable("c1"), importable("c2")] },
    });
    const claude = await screen.findByRole("checkbox", { name: /Claude/ });
    await user.click(claude);
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Choose Claude conversations" }));
    await user.click(screen.getByRole("checkbox", { name: /Conversation c1/ }));
    await user.click(claude);
    expect(screen.getByRole("button", { name: "Import 2 conversations" })).toBeEnabled();
  });
});
