import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyWorkspaceSettings, renderWithQueries } from "@/test-fixtures/render-with-queries";
import { screen } from "@/test-utils";
import * as client from "@/api/client";
import { ConversationReferencePopover } from "./ConversationReferencePopover";

const ITEM = {
  feature_id: 42,
  feature_title: "Fix flaky tests",
  feature_status: "archived",
  project_id: 3,
  project_name: "Cadencr",
  last_message_at: new Date(Date.now() - 2 * 60 * 60 * 1000 - 1000).toISOString(),
} as const;
const BASE = {
  listId: "conversations",
  query: "FLAKY",
  phase: "ready",
  items: [ITEM],
  selectedIndex: 0,
  error: null,
  disabled: false,
  onSelect: vi.fn(),
} as const;

beforeEach(() => {
  vi.spyOn(client, "customInstance").mockRejectedValue(new Error("offline"));
});

describe("ConversationReferencePopover", () => {
  it("reads state, title, project, then how long ago", () => {
    renderWithQueries(emptyWorkspaceSettings)(<ConversationReferencePopover {...BASE} />);
    const option = screen.getByRole("option");
    expect(option).toHaveTextContent("Fix flaky testsCadencr2h");
    expect(screen.getByLabelText("Archived")).toBeInTheDocument();
    expect(screen.getByText("flaky")).toHaveClass("cp-hl");
  });

  it("explains the missing MCP instead of listing", () => {
    renderWithQueries(emptyWorkspaceSettings)(
      <ConversationReferencePopover {...BASE} disabled phase="failed" items={[]} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Enable the workspace MCP");
  });
});
