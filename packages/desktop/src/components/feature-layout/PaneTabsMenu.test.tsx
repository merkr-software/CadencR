import { BotIcon, CodeIcon, TerminalIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@/test-utils";
import type { LayoutLeaf } from "@/stores/feature-layout-schema";
import { PaneTabsMenu } from "./PaneTabsMenu";
import type { FeatureTabs } from "./types";

const leaf: LayoutLeaf = {
  type: "leaf",
  id: "root",
  tabIds: ["agent", "terminal", "editor"],
  activeTabId: "agent",
};

// An unavailable tab has no entry: it is not offered.
const tabs = {
  agent: { label: "Agent", Icon: BotIcon, content: null },
  terminal: { label: "Terminal", Icon: TerminalIcon, content: null },
  git: { label: "Git", Icon: CodeIcon, content: null },
} as unknown as FeatureTabs;

describe("PaneTabsMenu", () => {
  it("lists the pane's tabs and marks the open one", async () => {
    const { user } = render(<PaneTabsMenu leaf={leaf} tabs={tabs} onActivateTab={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Tab: Agent" }));
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Agent", "Terminal"]);
    expect(items[0]).toBeChecked();
    expect(items[1]).not.toBeChecked();
  });

  it("asks for the tab again once the menu has given the focus back", async () => {
    const onActivateTab = vi.fn();
    const { user } = render(<PaneTabsMenu leaf={leaf} tabs={tabs} onActivateTab={onActivateTab} />);
    await user.click(screen.getByRole("button", { name: "Tab: Agent" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Terminal" }));
    await waitFor(() => expect(onActivateTab.mock.calls).toEqual([["terminal"], ["terminal"]]));
  });

  it("leaves the open tab alone when the menu is dismissed", async () => {
    const onActivateTab = vi.fn();
    const { user } = render(<PaneTabsMenu leaf={leaf} tabs={tabs} onActivateTab={onActivateTab} />);
    await user.click(screen.getByRole("button", { name: "Tab: Agent" }));
    await screen.findAllByRole("menuitemradio");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(onActivateTab).not.toHaveBeenCalled();
  });
});
