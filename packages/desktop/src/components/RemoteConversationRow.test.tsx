import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { noPluginIndicators, renderWithQueries } from "@/test-fixtures/render-with-queries";
import type { RemoteConversation } from "@/lib/mesh/sidebar-merge";
import { RemoteConversationRow } from "./RemoteConversationRow";

const render = renderWithQueries(noPluginIndicators);

const navigate = vi.hoisted(() => vi.fn());
const copied = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useRouterState: (options?: {
    select?: (state: { location: { pathname: string } }) => unknown;
  }) => {
    const state = { location: { pathname: "/" } };
    return options?.select ? options.select(state) : state;
  },
}));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: copied }));

const CONVERSATION: RemoteConversation = {
  rowId: -101,
  uuid: "6f1c6f3e-0000-4000-8000-000000000001",
  nodeId: "node-b",
  machineName: "Studio",
  featureId: 12,
  projectId: 3,
  projectPath: "/srv/app",
  feature: {
    id: -101,
    project_id: 1,
    title: "Fix the parser",
    status: "active",
    is_pinned: false,
    created_at: "2026-12-01 10:00:00",
    last_activity_at: "2026-12-01 10:00:00",
    type: "feature",
    uuid: "6f1c6f3e-0000-4000-8000-000000000001",
  },
  offline: false,
};

describe("context menu of another machine's conversation row", () => {
  beforeEach(() => {
    navigate.mockReset();
    copied.mockReset();
  });

  it("greys the entries that act on this machine and says where they run", async () => {
    const { user } = render(<RemoteConversationRow conversation={CONVERSATION} variant="tree" />);
    fireEvent.contextMenu(screen.getByText("Fix the parser"));
    const menu = await screen.findByRole("menu");
    for (const name of [
      "Pin",
      "Rename",
      "Mark as unread",
      "Set label",
      "Copy branch",
      "Copy worktree path",
      "Archive",
    ]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    }
    expect(menu).toHaveTextContent("Available on Studio, where this conversation runs");

    await user.click(screen.getByRole("menuitem", { name: "Copy feature title" }));
    expect(copied).toHaveBeenCalledWith("Fix the parser", "Feature title copied");
  });

  it("opens the conversation on its machine from the menu", async () => {
    const { user } = render(<RemoteConversationRow conversation={CONVERSATION} variant="tree" />);
    fireEvent.contextMenu(screen.getByText("Fix the parser"));
    await user.click(await screen.findByRole("menuitem", { name: "Open" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/machines/$machineId/conversations/$conversationUuid",
      params: { machineId: "node-b", conversationUuid: CONVERSATION.uuid },
    });
  });
});
