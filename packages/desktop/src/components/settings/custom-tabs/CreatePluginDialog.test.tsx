import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@/test-utils";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import { emptyWorkspaceSettings, renderWithQueries } from "@/test-fixtures/render-with-queries";
import { serviceError } from "./custom-tabs-fixtures";
import { CreatePluginDialog } from "./CreatePluginDialog";
import { MAX_NAME_LENGTH } from "./CreatePluginFields";
import { ROOT_LEAF_ID } from "@/stores/feature-layout-schema";
import { findLeafById, useFeatureLayoutStore } from "@/stores/feature-layout-store";

const render = renderWithQueries(emptyWorkspaceSettings);

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(() => Promise.resolve()),
  authoring: vi.fn(),
  createBundle: vi.fn(),
  setFeatureSetting: vi.fn<() => Promise<unknown>>(() => Promise.resolve({})),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("@/api/generated", async (importOriginal) => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    ...(await importOriginal<typeof import("@/api/generated")>()),
    usePluginTabAuthoring: () => useMutation({ mutationFn: mocks.authoring }),
    usePluginBundleCreate: () => useMutation({ mutationFn: mocks.createBundle }),
    setFeatureSetting: mocks.setFeatureSetting,
  };
});

// jsdom loads no theme stylesheet to read the colors from.
vi.mock("@/lib/themes/copy", () => ({
  copiedTheme: (source: { id: string }, label: string) => ({ label, copyOf: source.id }),
}));

const WORKSPACE = { plugin_id: "graph", project_id: 4, feature_id: 9, dir: "/tabs/graph" };

describe("CreatePluginDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useFeatureLayoutStore.setState({ features: {} });
  });

  it("requires a name and bounds both fields", () => {
    render(<CreatePluginDialog onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Create plugin" })).toBeDisabled();
    expect(screen.getByLabelText("Name")).toHaveAttribute("maxLength", String(MAX_NAME_LENGTH));
    expect(screen.getByLabelText(/Description/)).toHaveAttribute("maxLength", "280");
  });

  it("creates a tab by default and opens its conversation", async () => {
    mocks.authoring.mockResolvedValue(WORKSPACE);
    const onClose = vi.fn();
    const { user } = render(<CreatePluginDialog onClose={onClose} />);
    await user.type(screen.getByLabelText("Name"), "  Changed files graph ");
    await user.type(screen.getByLabelText(/Description/), "Files this feature changed.");
    await user.click(screen.getByRole("button", { name: "Create plugin" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.authoring.mock.calls[0]?.[0]).toEqual({
      data: { name: "Changed files graph", description: "Files this feature changed." },
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Plugin created", expect.any(Object));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/projects/$projectId/features/$featureId",
      params: { projectId: "4", featureId: "9" },
    });
    // The new conversation opens with its tab placed behind the agent.
    const layout = useFeatureLayoutStore.getState().features[9];
    const root = layout && findLeafById(layout.splitRoot, ROOT_LEAF_ID);
    expect(root?.tabIds).toContain("plugin:graph");
    expect(root?.activeTabId).toBe("agent");
    // ...and that placement is saved, since nothing else would save it.
    expect(mocks.setFeatureSetting).toHaveBeenCalledWith(9, {
      key: "layout_state",
      value: expect.stringContaining("plugin:graph"),
    });
  });

  it("keeps the dialog busy until the placement is saved, and leaves the tab out if it fails", async () => {
    mocks.authoring.mockResolvedValue(WORKSPACE);
    let failSave!: (error: unknown) => void;
    mocks.setFeatureSetting.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failSave = reject)),
    );
    const onClose = vi.fn();
    const { user } = render(<CreatePluginDialog onClose={onClose} />);
    await user.type(screen.getByLabelText("Name"), "Graph");
    await user.click(screen.getByRole("button", { name: "Create plugin" }));

    await waitFor(() => expect(mocks.setFeatureSetting).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /Creating/ })).toBeDisabled();
    expect(useFeatureLayoutStore.getState().features[9]).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();

    failSave(serviceError(500, "INTERNAL_ERROR", "disk full"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Could not save the new tab's placement: disk full",
    );
    expect(useFeatureLayoutStore.getState().features[9]).toBeUndefined();
    // The tab exists either way: its conversation still opens.
    expect(mocks.navigate).toHaveBeenCalled();
  });

  it("shows the service's refusal inline", async () => {
    mocks.authoring.mockRejectedValue(
      serviceError(400, "PLUGIN_TAB_NAME_INVALID", "name must be 1–64 characters"),
    );
    const { user } = render(<CreatePluginDialog onClose={vi.fn()} />);
    await user.type(screen.getByLabelText("Name"), "x");
    await user.click(screen.getByRole("button", { name: "Create plugin" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("name must be 1–64 characters");
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
  });

  it("hands a half-made tab over to its card", async () => {
    const message =
      "custom tab `graph` was created at /tabs/graph, but its project could not be prepared: busy";
    mocks.authoring.mockRejectedValue(
      serviceError(409, "PLUGIN_TAB_PROJECT_SETUP_FAILED", message),
    );
    const onClose = vi.fn();
    const { user } = render(<CreatePluginDialog onClose={onClose} />);
    await user.type(screen.getByLabelText("Name"), "Graph");
    await user.click(screen.getByRole("button", { name: "Create plugin" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.toastError).toHaveBeenCalledWith(message, {
      description: expect.stringContaining("Settings → Plugins"),
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("creates a tab or a page alone from another device", async () => {
    mocks.authoring.mockResolvedValue(WORKSPACE);
    const onClose = vi.fn();
    const { user } = render(<CreatePluginDialog onClose={onClose} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    await user.click(screen.getByRole("radio", { name: "Sidebar page" }));
    await user.type(screen.getByLabelText("Name"), "Releases");
    await user.click(screen.getByRole("button", { name: "Create plugin" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.authoring.mock.calls[0]?.[0]).toEqual({ data: { name: "Releases", page: true } });
    // A page has no place in a conversation.
    expect(mocks.setFeatureSetting).not.toHaveBeenCalled();
  });

  describe("on the computer Cadencr runs on", () => {
    const BUNDLE = { bundle_id: "aurora", project_id: 4, feature_id: 9, dir: "/bundles/aurora" };

    beforeEach(() => setDesktopBridgeOverrideForTests({ isElectron: true }));
    afterEach(clearDesktopBridgeOverrideForTests);

    /** The tab is checked at first: a click on a part checks or unchecks it. */
    async function fill(parts: string[], onClose = vi.fn()) {
      const rendered = render(<CreatePluginDialog onClose={onClose} />);
      await rendered.user.type(screen.getByLabelText("Name"), "Aurora");
      for (const part of parts) await rendered.user.click(screen.getByLabelText(part));
      return { ...rendered, onClose };
    }

    it("creates a page alone in a folder of its own", async () => {
      mocks.authoring.mockResolvedValue(WORKSPACE);
      const { user, onClose } = await fill(["Sidebar page", "Conversation tab"]);
      await user.click(screen.getByRole("button", { name: "Create plugin" }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(mocks.authoring.mock.calls[0]?.[0]).toEqual({ data: { name: "Aurora", page: true } });
      expect(mocks.createBundle).not.toHaveBeenCalled();
    });

    it("creates a plugin of several parts, and shows its tab in its conversation", async () => {
      mocks.createBundle.mockResolvedValue({ ...BUNDLE, tab_id: "aurora-tab" });
      const { user, onClose } = await fill(["Sidebar page"]);
      await user.click(screen.getByRole("button", { name: "Create plugin" }));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(mocks.createBundle.mock.calls[0]?.[0]).toEqual({
        data: { name: "Aurora", tab: true, page: true, provider: false },
      });
      expect(mocks.setFeatureSetting).toHaveBeenCalledWith(9, {
        key: "layout_state",
        value: expect.stringContaining("plugin:aurora-tab"),
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith("Plugin created", expect.any(Object));
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/projects/$projectId/features/$featureId",
        params: { projectId: "4", featureId: "9" },
      });
    });

    it("sends only the chosen parts, the theme as a copy of the current one", async () => {
      mocks.createBundle.mockResolvedValue(BUNDLE);
      const { user, onClose } = await fill(["Conversation tab", "Agent provider", "Theme"]);
      await user.click(screen.getByRole("button", { name: "Create plugin" }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(mocks.createBundle.mock.calls[0]?.[0]).toEqual({
        data: {
          name: "Aurora",
          tab: false,
          page: false,
          provider: true,
          theme: { label: "Aurora", copyOf: "cadencr-dark" },
        },
      });
      // No tab among the parts: the conversation keeps its own layout.
      expect(mocks.setFeatureSetting).not.toHaveBeenCalled();
    });

    it("needs at least one part", async () => {
      const { user } = await fill(["Conversation tab"]);
      expect(screen.getByRole("button", { name: "Create plugin" })).toBeDisabled();
      expect(screen.getByRole("status")).toHaveTextContent("Choose at least one.");
      await user.click(screen.getByLabelText("Theme"));
      expect(screen.getByRole("button", { name: "Create plugin" })).toBeEnabled();
    });

    it("hands a half-made plugin over to its card", async () => {
      mocks.createBundle.mockRejectedValue(
        serviceError(409, "PLUGIN_BUNDLE_SETUP_FAILED", "its setup did not finish"),
      );
      const { user, onClose } = await fill(["Sidebar page"]);
      await user.click(screen.getByRole("button", { name: "Create plugin" }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(mocks.toastError).toHaveBeenCalledWith("its setup did not finish", {
        description: expect.stringContaining("Settings → Plugins"),
      });
      expect(mocks.navigate).not.toHaveBeenCalled();
    });
  });
});
