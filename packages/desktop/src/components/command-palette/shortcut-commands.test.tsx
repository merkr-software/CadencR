import { describe, expect, it, vi, beforeEach } from "vitest";
import { Command as CommandPrimitive } from "cmdk";
import { render, screen } from "@/test-utils";
import { translateUi } from "@/lib/i18n/ui";
import { REMOTE_ONLY_TOAST_ID } from "@/lib/mesh/remote-workspace";
import type { PaletteCommand } from "@/lib/command-palette/palette-types";
import { PaletteRow } from "./PaletteRows";
import { remoteOnlyCommands, shortcutCommands } from "./shortcut-commands";

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast")>();
  return { ...actual, toast: Object.assign(actual.toast, { info: toastInfo }) };
});

const REMOTE = { nodeId: "node-b", machineName: "Studio" };
const REASON = "Available on Studio, where this conversation runs";

function byId(commands: readonly PaletteCommand[], id: string): PaletteCommand | undefined {
  return commands.find((command) => command.id === id);
}

describe("palette commands on another machine's conversation", () => {
  beforeEach(() => toastInfo.mockReset());

  it("lists a registered pane command as usual on this machine's conversation", () => {
    const commands = shortcutCommands(["pane-terminal", "pane-agent"], true, null, translateUi);
    expect(byId(commands, "shortcut-pane-terminal")?.unavailableReason).toBeUndefined();
    expect(remoteOnlyCommands(null, translateUi)).toEqual([]);
  });

  it("greys this machine's commands with their reason instead of hiding them", () => {
    // Root-level handlers (archive) stay registered; nothing local is open.
    const registered = shortcutCommands(
      ["delete-feature", "toggle-sidebar"],
      false,
      REMOTE,
      translateUi,
    );
    expect(byId(registered, "shortcut-delete-feature")).toBeUndefined();
    expect(byId(registered, "shortcut-toggle-sidebar")).toBeDefined();

    const greyed = remoteOnlyCommands(REMOTE, translateUi);
    for (const id of [
      "pane-terminal",
      "pane-git",
      "pane-editor",
      "pane-browser",
      "git-commit",
      "delete-feature",
    ]) {
      const command = byId(greyed, `shortcut-${id}`);
      expect(command?.unavailableReason).toBe(REASON);
      expect(command?.description).toBe(REASON);
    }
    // The agent tab and conversation search work there: not greyed.
    expect(byId(greyed, "shortcut-pane-agent")).toBeUndefined();
    expect(byId(greyed, "shortcut-conversation-search")).toBeUndefined();
  });

  it("says where a greyed command runs when picked", async () => {
    await byId(remoteOnlyCommands(REMOTE, translateUi), "shortcut-pane-git")?.run?.();
    expect(toastInfo).toHaveBeenCalledWith(
      "Git is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
  });

  it("renders a greyed row with its reason, still pickable", async () => {
    const command = byId(remoteOnlyCommands(REMOTE, translateUi), "shortcut-pane-terminal");
    if (!command) throw new Error("no terminal command");
    const onPick = vi.fn();
    const { user } = render(
      <CommandPrimitive shouldFilter={false}>
        <CommandPrimitive.List>
          <PaletteRow
            entry={{ kind: "command", key: command.id, command, ranges: [] }}
            projectName={undefined}
            now={0}
            onPick={onPick}
          />
        </CommandPrimitive.List>
      </CommandPrimitive>,
    );
    const row = screen.getByRole("option", { name: /Show Terminal tab/ });
    expect(row).toHaveAttribute("data-unavailable", "true");
    expect(row).toHaveTextContent(REASON);
    await user.click(row);
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});
