import { beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarWorkspacesContext } from "@/hooks/useSidebarWorkspaces";
import { DEFAULT_SIDEBAR_WORKSPACE } from "@/lib/sidebar-workspaces";
import { render, screen, waitFor, within } from "@/test-utils";
import { SidebarWorkspaceSwitcher } from "./SidebarWorkspaceSwitcher";

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));
vi.mock("@/components/RuntimeModelPicker", () => ({ RuntimeModelPicker: () => null }));
vi.mock("@/api/agentRuntime", () => ({
  useAgentCatalog: () => ({
    data: {
      providers: [{ id: "example", label: "Example", profile_capability: true, models: [] }],
    },
    isSuccess: true,
  }),
  useAgentProfiles: (providerId?: string) => ({
    data: { profiles: providerId ? [{ id: "work", label: "Work profile" }] : [] },
    isSuccess: Boolean(providerId),
  }),
}));

function renderSwitcher() {
  const setActiveWorkspace = vi.fn();
  const saveWorkspace = vi.fn(async () => true);
  const view = render(
    <SidebarWorkspacesContext
      value={{
        activeWorkspace: DEFAULT_SIDEBAR_WORKSPACE,
        workspaces: [DEFAULT_SIDEBAR_WORKSPACE, { id: "studio", name: "Studio" }],
        projectWorkspaceIds: {},
        error: null,
        isLoading: false,
        isSaving: false,
        setActiveWorkspace,
        saveWorkspace,
        moveProject: async () => true,
      }}
    >
      <SidebarWorkspaceSwitcher />
    </SidebarWorkspacesContext>,
  );
  return { ...view, saveWorkspace, setActiveWorkspace };
}

describe("SidebarWorkspaceSwitcher", () => {
  beforeEach(() => {
    layout.phone = false;
  });

  it("keeps the desktop switcher as a dropdown", async () => {
    const { user, setActiveWorkspace } = renderSwitcher();
    await user.click(screen.getByRole("button", { name: "Switch workspace (Default)" }));
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: "Studio" }));
    expect(setActiveWorkspace).toHaveBeenCalledExactlyOnceWith("studio");
  });

  it("switches workspaces from a bottom sheet on the phone layout", async () => {
    layout.phone = true;
    const { user, setActiveWorkspace } = renderSwitcher();
    const trigger = screen.getByRole("button", { name: "Switch workspace (Default)" });
    await user.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "Workspaces" });
    expect(sheet).toHaveAttribute("data-phone-sheet");
    expect(within(sheet).getByRole("button", { name: "Default" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await user.click(within(sheet).getByRole("button", { name: "Studio" }));
    expect(setActiveWorkspace).toHaveBeenCalledExactlyOnceWith("studio");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("opens workspace profiles and each theme in a sheet over phone settings", async () => {
    layout.phone = true;
    const { user, saveWorkspace } = renderSwitcher();
    const trigger = screen.getByRole("button", { name: "Switch workspace (Default)" });
    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "Workspace settings" }));
    const settings = await screen.findByRole("dialog", { name: "Workspace settings" });
    expect(screen.queryByRole("dialog", { name: "Workspaces" })).not.toBeInTheDocument();
    await waitFor(() => expect(settings).toHaveFocus());
    await user.tab();
    expect(within(settings).getByRole("textbox", { name: "Workspace name" })).toHaveFocus();

    for (const [field, choice] of [
      ["Default profile", "Work profile"],
      ["Light theme", "CadencR Light"],
      ["Dark theme", "Dracula"],
    ]) {
      const picker = within(settings).getByRole("button", { name: field });
      await user.click(picker);
      const sheet = await screen.findByRole("dialog", { name: field });
      expect(sheet).toHaveAttribute("data-phone-sheet");
      await user.click(within(sheet).getByRole("button", { name: choice }));
      expect(picker).toHaveTextContent(choice);
      await waitFor(() => expect(picker).toHaveFocus());
    }

    await user.click(within(settings).getByRole("button", { name: "Save" }));
    expect(saveWorkspace).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        defaultProfile: { providerId: "example", profileId: "work" },
        lightThemeId: "cadencr-light",
        darkThemeId: "dracula",
      }),
      DEFAULT_SIDEBAR_WORKSPACE,
    );
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
