import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { render } from "@/test-utils";
import { REMOTE_ONLY_TOAST_ID } from "@/lib/mesh/remote-workspace";
import { RemoteHeaderControls } from "./RemoteUnavailableControl";
import { RemoteUnavailableShortcuts } from "./RemoteUnavailableShortcuts";
import { RemotePhoneTabBar, RemoteWorkspaceTabStrip } from "./RemoteWorkspaceTabs";

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast")>();
  return { ...actual, toast: Object.assign(actual.toast, { info: toastInfo }) };
});
vi.mock("@/lib/shortcuts/format", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  PLATFORM_IS_MAC: true,
}));

const REASON = "Available on Studio, where this conversation runs";

describe("greyed pane tabs and buttons on another machine's conversation", () => {
  beforeEach(() => toastInfo.mockReset());

  it("keeps the Agent tab on screen and greys out Terminal, Git, Editor, Browser and Preview", () => {
    render(<RemoteWorkspaceTabStrip machineName="Studio" />);
    expect(screen.getByRole("tab", { name: /Agent/ })).toHaveAttribute("data-state", "active");
    for (const name of ["Terminal", "Git", "Editor", "Browser", "Preview"]) {
      const tab = screen.getByRole("tab", { name: new RegExp(name) });
      expect(tab).toHaveAttribute("aria-disabled", "true");
      expect(tab).toHaveAccessibleDescription(REASON);
      expect(tab).toHaveAttribute("data-state", "inactive");
      // No tab panel is mounted here, so none is named.
      expect(tab).not.toHaveAttribute("aria-controls");
    }
    expect(screen.getByRole("button", { name: "Auto layout" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "Layouts" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("shows the reason in the tooltip and leaves the agent on screen on a press", async () => {
    const { user } = render(<RemoteWorkspaceTabStrip machineName="Studio" />);
    const terminal = screen.getByRole("tab", { name: /Terminal/ });
    await user.hover(terminal);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(REASON);
    await user.click(terminal);
    expect(toastInfo).toHaveBeenCalledWith(
      "Terminal is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
    expect(screen.getByRole("tab", { name: /Agent/ })).toHaveAttribute("data-state", "active");
  });

  it("says where the header's Git and custom actions run when clicked", async () => {
    const { user } = render(<RemoteHeaderControls machineName="Studio" />);
    await user.click(screen.getByRole("button", { name: "Git actions" }));
    expect(toastInfo).toHaveBeenLastCalledWith(
      "Git actions is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
    await user.click(screen.getByRole("button", { name: "Custom actions" }));
    expect(toastInfo).toHaveBeenLastCalledWith(
      "Custom actions is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
  });

  it("names the other machine when the registry has no name for it yet", () => {
    render(<RemoteWorkspaceTabStrip machineName={null} />);
    expect(screen.getByRole("tab", { name: /Git/ })).toHaveAccessibleDescription(
      "Available on the other machine, where this conversation runs",
    );
  });

  it("greys the phone tab bar the same way: a tap says why", async () => {
    const { user } = render(<RemotePhoneTabBar machineName="Studio" />);
    expect(screen.getByRole("tab", { name: "Agent" })).toHaveAttribute("aria-selected", "true");
    const files = screen.getByRole("tab", { name: "Files" });
    expect(files).toHaveAttribute("aria-disabled", "true");
    await user.click(files);
    expect(toastInfo).toHaveBeenCalledWith(
      "Editor is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
  });
});

describe("shortcuts of this machine's actions on another machine's conversation", () => {
  beforeEach(() => toastInfo.mockReset());

  it("opens nothing and says why once per press, under one toast", async () => {
    const { user } = render(<RemoteUnavailableShortcuts machineName="Studio" />);
    await user.keyboard("{Meta>}{Shift>}t{/Shift}{/Meta}");
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo).toHaveBeenCalledWith(
      "Terminal is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
    await user.keyboard("{Meta>}{Shift>}k{/Shift}{/Meta}");
    expect(toastInfo).toHaveBeenLastCalledWith(
      "Commit is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
  });

  it("matches ⌥⌘1–9 by the digit's key position, where Option changes the character", () => {
    render(<RemoteUnavailableShortcuts machineName="Studio" />);
    // ⌥⌘1 on a macOS keyboard: Option turns the 1 into ¡.
    fireEvent.keyDown(window, { key: "¡", code: "Digit1", metaKey: true, altKey: true });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo).toHaveBeenCalledWith(
      "Custom actions is available on Studio, where this conversation runs",
      { id: REMOTE_ONLY_TOAST_ID },
    );
  });

  it("leaves the shortcuts that work on a remote conversation alone", async () => {
    const { user } = render(<RemoteUnavailableShortcuts machineName="Studio" />);
    // ⌘⇧A (Agent tab) and ⌘K (palette) are not this machine's actions.
    await user.keyboard("{Meta>}{Shift>}a{/Shift}{/Meta}");
    await user.keyboard("{Meta>}k{/Meta}");
    expect(toastInfo).not.toHaveBeenCalled();
  });
});
