import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { createMockGitStatus } from "@/test-fixtures";
import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { toast } from "sonner";
import { act, fireEvent, render, screen } from "@/test-utils";
import { changeUiLanguage } from "@/shared/ui-i18n";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import { useFeatureTitle } from "@/hooks/useFeatureTitle";
import { formatCompactCombo } from "@/lib/shortcuts/format";
import { getRegistryShortcut } from "@/lib/shortcuts/resolve";
import { FeatureTopBar } from "./FeatureTopBar";

function hideRail(): void {
  useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, rail: "none" } });
}

/** The session "s1" reports a ready worktree on `branch`. */
function setWorktree(branch: string): void {
  useWsSessionStore.setState({
    sessions: { s1: { ...createSessionEntry(), worktreeStatus: "ready", worktreeBranch: branch } },
  });
}

const platformMock = vi.hoisted(() => ({ hasMacWindowControls: false }));

vi.mock("@tanstack/react-hotkeys", () => ({
  useHotkeys: vi.fn(),
}));

vi.mock("@/lib/mac-window-controls", () => ({
  get HAS_MAC_WINDOW_CONTROLS() {
    return platformMock.hasMacWindowControls;
  },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...props }: { children: unknown; to: string }) => {
    const React = require("react");
    return React.createElement("a", { ...props, href: to }, children);
  },
}));

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({
    themeId: "dracula",
    theme: {
      logo: {
        src: "dracula-logo.svg",
        alt: "Cadencr",
        variant: "dark",
        displayScale: 1.24,
      },
    },
    setTheme: vi.fn(),
    isLoading: false,
  }),
}));

const mockSetFeatureSetting = vi.fn();
const mockAutoName = vi.fn();
let mockAutoNameError: unknown = null;

let mockFeatureData: Record<string, unknown> | undefined = {
  id: 1,
  title: "My Test Feature",
  type: "ws-session",
  project_id: 1,
  created_at: "2024-01-01",
};

let mockFeatureError: Error | null = null;
/** What the sidebar's list holds: it stands in while the feature itself is missing. */
let mockListedFeature: Record<string, unknown> | undefined;

vi.mock("@/components/ToastScope", () => ({
  scopedToastDescription: (scope: unknown, description?: unknown) => ({ scope, description }),
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeature: vi.fn(() => ({ data: mockFeatureData, error: mockFeatureError })),
  useGetFeatureSettings: vi.fn(() => ({
    data: [{ key: "worktree_branch", value: "feature/my-branch" }],
  })),
  getGetFeatureSettingsQueryKey: vi.fn((id: number) => ["features", "settings", id]),
  useSetFeatureSetting: vi.fn(() => ({ mutate: mockSetFeatureSetting })),
  useAutoNameFeature: vi.fn(
    ({ mutation }: { mutation: { onError: (error: unknown) => void } }) => ({
      mutate: (variables: { id: number }) => {
        mockAutoName(variables);
        if (mockAutoNameError) mutation.onError(mockAutoNameError);
      },
    }),
  ),
  useListFeatureWorktrees: vi.fn(() => ({ data: [], isLoading: false, error: null })),
  useGetFileBlobShas: vi.fn(() => ({ data: [] })),
  // GitActionButton + BranchChip dependencies — feature/git-workflow-overhaul.
  PushForceMode: { none: "none", force: "force", "force-with-lease": "force-with-lease" },
  usePush: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
  useCommit: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
  useMergeFeatureBranch: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
  useUpdateBranch: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
  useGetUncommittedFiles: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  getGetGitStatusQueryKey: (params: { feature_id: number }) => ["/api/git/status", params],
  useListBranches: vi.fn(() => ({ data: [], isLoading: false, isError: false })),
  useUpdateTargetBranch: vi.fn(() => ({ mutateAsync: vi.fn() })),
  getCompareUrl: vi.fn(),
}));

// The collapsed chrome gains a season button during an event: keep the date out of these tests.
vi.mock("@/lib/season/season-events", () => ({ useSeasonEvent: () => null }));

// The embedded (unified-grid) header reads live attention; the full store
// graph would need the whole generated API client.
vi.mock("@/hooks/useFeatureAttention", () => ({
  useFeatureAttention: () => ({ state: "idle", sourceFeatureId: 0 }),
}));

vi.mock("@/stores/session-status-handlers", () => ({ lookupFeature: () => mockListedFeature }));

vi.mock("@/stores/session-status-selectors", () => ({
  useFeatureStatus: () => ({ status: "idle", kind: null }),
}));

// The launcher pulls in network hooks we don't care about for these tests.
vi.mock("./custom-actions/CustomActionsLauncher", () => ({
  CustomActionsLauncher: () => {
    const React = require("react");
    return React.createElement("div", { "data-testid": "custom-actions-bar" });
  },
}));

vi.mock("@/hooks/useFeatureTitle", () => ({
  useFeatureTitle: vi.fn(() => ({ title: null, isAutoNaming: false })),
}));

vi.mock("@/components/ProjectBadge", () => ({
  ProjectBadge: ({ projectId }: { projectId: number }) => {
    const React = require("react");
    return React.createElement("span", { "data-testid": `color-dot-${projectId}` });
  },
}));

// Mock ModelSelector
vi.mock("./ModelSelector", () => ({
  ModelSelector: () => {
    const React = require("react");
    return React.createElement("div", { "data-testid": "model-selector" });
  },
}));

const mockSetCollapsed = vi.fn();
const EXPAND_TITLE = `Expand sidebar (${formatCompactCombo(
  getRegistryShortcut("toggle-sidebar").keys,
)})`;
let mockSidebarCollapsed = false;

vi.mock("@/components/SidebarContext", () => ({
  useSidebarCollapsed: () => ({ collapsed: mockSidebarCollapsed, setCollapsed: mockSetCollapsed }),
}));

describe("FeatureTopBar", () => {
  beforeEach(() => {
    mockSetFeatureSetting.mockClear();
    mockSetCollapsed.mockClear();
    mockAutoName.mockClear();
    mockAutoNameError = null;
    mockFeatureError = null;
    mockListedFeature = undefined;
    mockSidebarCollapsed = false;
    platformMock.hasMacWindowControls = false;
    useSidebarConfigStore.setState({ config: DEFAULT_SIDEBAR_CONFIG });
    useGitStatusStore.setState(useGitStatusStore.getInitialState());
    mockFeatureData = {
      id: 1,
      title: "My Test Feature",
      type: "ws-session",
      project_id: 1,
      created_at: "2024-01-01",
    };
  });

  describe("before the feature has loaded", () => {
    beforeEach(() => {
      mockFeatureData = undefined;
    });

    it("is there without a title, then only gains it", () => {
      const { container, rerender } = render(<FeatureTopBar featureId={1} projectId={1} />);
      const header = container.querySelector("[data-feature-header]");
      expect(header).toBeInTheDocument();
      // As tall as the title's 28px line: 20px and a 4px margin on each side.
      expect(header?.querySelector(".animate-pulse")).toHaveClass("h-5", "my-1");
      expect(screen.queryByRole("heading")).not.toBeInTheDocument();

      mockFeatureData = { id: 1, title: "My Test Feature" };
      rerender(<FeatureTopBar featureId={1} projectId={1} />);
      expect(screen.getByRole("heading", { name: "My Test Feature" })).toBeInTheDocument();
      expect(container.querySelector("[data-feature-header]")).toBe(header);
    });

    it("takes its title and label from the sidebar's list", () => {
      mockListedFeature = { id: 1, title: "Listed title", label: "Review" };
      render(<FeatureTopBar featureId={1} projectId={1} />);
      expect(screen.getByRole("heading", { name: "Listed title" })).toBeInTheDocument();
      expect(screen.getByText("Review")).toBeInTheDocument();
    });

    it("shows the live title", () => {
      vi.mocked(useFeatureTitle).mockReturnValueOnce({ title: "Live title", isAutoNaming: false });
      render(<FeatureTopBar featureId={1} projectId={1} />);
      expect(screen.getByRole("heading", { name: "Live title" })).toBeInTheDocument();
    });

    it("keeps the listed title when the feature cannot be loaded", () => {
      mockFeatureError = new Error("");
      mockListedFeature = { id: 1, title: "Listed title" };
      render(<FeatureTopBar featureId={1} projectId={1} />);
      expect(screen.getByRole("heading", { name: "Listed title" })).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("stays when neither can name the feature, and says why", () => {
      mockFeatureError = new Error("");
      const { container } = render(<FeatureTopBar featureId={1} projectId={1} />);
      expect(container.querySelector("[data-feature-header]")).toBeInTheDocument();
      const alert = screen.getByRole("alert", { name: "Could not load this conversation" });
      expect(alert).toHaveClass("leading-7");
      expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    });
  });

  it("renders the feature title without the legacy status badge", () => {
    render(<FeatureTopBar featureId={1} projectId={1} />);
    expect(screen.getByText("My Test Feature")).toBeInTheDocument();
    expect(screen.queryByText("in-progress")).not.toBeInTheDocument();
  });

  it("hides Git controls and stale worktree details without removing custom actions", () => {
    useGitStatusStore
      .getState()
      .setStatus(createMockGitStatus({ feature_id: 1, current_branch: "stale" }));
    setWorktree("stale");
    render(
      <WorkspaceGitContext
        value={{ hasGit: false, branch: undefined, error: null, retry: vi.fn() }}
      >
        <FeatureTopBar featureId={1} projectId={1} sessionId="s1" />
      </WorkspaceGitContext>,
    );
    expect(screen.getByTestId("custom-actions-bar")).toBeInTheDocument();
    expect(screen.queryByText("stale")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /git actions|worktree setup|commit|push/i }),
    ).not.toBeInTheDocument();
  });

  it("carries the worktree summary inside the header and the details below it", async () => {
    setWorktree("feature/my-branch");
    const { user } = render(<FeatureTopBar featureId={1} projectId={1} sessionId="s1" />);
    const header = screen
      .getByRole("heading", { name: "My Test Feature" })
      .closest("[data-feature-header]");
    expect(header).not.toBeNull();
    const toggle = screen.getByRole("button", { name: /worktree setup/i });
    expect(header).toContainElement(toggle);
    expect(screen.queryByRole("list", { name: "Conversation launch" })).not.toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(header).not.toContainElement(screen.getByRole("list", { name: "Conversation launch" }));
  });

  it("renders the feature label next to the title", () => {
    mockFeatureData = { ...mockFeatureData, label: "Review" };
    render(<FeatureTopBar featureId={1} projectId={1} />);
    expect(screen.getByText("Review")).toBeInTheDocument();
  });

  it("auto-renames from the feature title context menu", async () => {
    const { user } = render(<FeatureTopBar featureId={1} projectId={1} />);

    fireEvent.contextMenu(screen.getByRole("heading", { name: "My Test Feature" }));
    await user.click(await screen.findByText("Auto-rename"));

    expect(mockAutoName).toHaveBeenCalledWith({ id: 1 });
  });

  it("hides native views, which would cover the title's menu, until it closes", async () => {
    const setBrowserSuppressed = vi.fn(async () => undefined);
    setDesktopBridgeOverrideForTests({ isElectron: true, setBrowserSuppressed });
    onTestFinished(clearDesktopBridgeOverrideForTests);
    const { user } = render(<FeatureTopBar featureId={1} projectId={1} />);

    fireEvent.contextMenu(screen.getByRole("heading", { name: "My Test Feature" }));
    await screen.findByText("Auto-rename");
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(true);

    await user.keyboard("{Escape}");
    expect(screen.queryByText("Auto-rename")).not.toBeInTheDocument();
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(false);
  });

  it("explains a masked database error from the auto-rename request", async () => {
    mockAutoNameError = {
      isAxiosError: true,
      response: { data: { code: "DATABASE_ERROR", error: "Internal server error" } },
    };
    const showError = vi.spyOn(toast, "error").mockReturnValue("test-toast");
    try {
      const { user } = render(<FeatureTopBar featureId={1} projectId={1} />);
      fireEvent.contextMenu(screen.getByRole("heading", { name: "My Test Feature" }));
      await user.click(await screen.findByText("Auto-rename"));

      expect(showError).toHaveBeenCalledExactlyOnceWith(
        "A database error prevented auto-renaming this conversation. Try again.",
      );
    } finally {
      showError.mockRestore();
    }
  });

  it.each([
    [
      "AUTO_NAME_TIMEOUT",
      undefined,
      "The auto-naming provider did not finish in time.",
      "Le fournisseur de renommage automatique n’a pas terminé à temps. Réessayez ou choisissez un modèle de renommage plus rapide.",
    ],
    [
      "RUNTIME_CLOSE_FAILED",
      "close_failed",
      "The auto-naming provider did not close cleanly. Try again.",
      "Le fournisseur de renommage automatique ne s’est pas arrêté correctement. Réessayez.",
    ],
    [
      "RUNTIME_CLOSE_FAILED",
      "close_timeout",
      "The auto-naming provider did not close in time. Try again.",
      "Le fournisseur de renommage automatique ne s’est pas arrêté à temps. Réessayez.",
    ],
    [
      "SETTINGS_INVALID",
      "settings_prompt",
      "The settings for the auto-naming system prompt are invalid.",
      "Les réglages concernant le prompt système de renommage automatique sont invalides. Vérifiez-les via Modifier le JSON dans les réglages de l’espace de travail.",
    ],
    [
      "SETTINGS_INVALID",
      undefined,
      "/tmp/settings.json: expected an object",
      "/tmp/settings.json: expected an object",
    ],
  ])(
    "presents the right French auto-rename error for %s (%s)",
    async (code, reason, error, expected) => {
      await changeUiLanguage("fr-FR");
      mockAutoNameError = {
        isAxiosError: true,
        response: {
          data: { code, error, details: reason ? { auto_name_reason: reason } : undefined },
        },
      };
      const showError = vi.spyOn(toast, "error").mockReturnValue("test-toast");
      try {
        const { user } = render(<FeatureTopBar featureId={1} projectId={1} />);
        fireEvent.contextMenu(screen.getByRole("heading", { name: "My Test Feature" }));
        await user.click(await screen.findByText("Renommer automatiquement"));
        expect(showError).toHaveBeenCalledExactlyOnceWith(expected);
      } finally {
        showError.mockRestore();
        await act(async () => changeUiLanguage("en-US"));
      }
    },
  );

  it("shows auto-rename on default session titles so users can retry after a failure", async () => {
    mockFeatureData = {
      ...mockFeatureData,
      title: "Session 3",
      type: "ws-session",
    };
    render(<FeatureTopBar featureId={1} projectId={1} mode="session" />);

    fireEvent.contextMenu(screen.getByRole("heading", { name: "Session 3" }));

    expect(await screen.findByText("Auto-rename")).toBeInTheDocument();
  });

  it("shows the live branch and offers Push when local commits are ahead", () => {
    useGitStatusStore.getState().setStatus(
      createMockGitStatus({
        current_branch: "feature/live",
        ahead_of_remote: 3,
        ahead_of_target: 3,
        behind_target: 0,
        has_remote: true,
        computed_at: 1,
      }),
    );
    render(<FeatureTopBar featureId={1} projectId={1} />);
    expect(screen.getByRole("button", { name: /^Branch feature\/live/ })).toHaveTextContent(
      "feature/live",
    );
    expect(screen.getByRole("button", { name: "Push" })).toBeEnabled();
  });

  it("keeps collapsed chrome mounted while toggling its accessibility state", () => {
    platformMock.hasMacWindowControls = true;
    const { container, rerender } = render(<FeatureTopBar featureId={1} projectId={1} />);
    const chrome = container.querySelector("[data-sidebar-collapsed-chrome]");
    expect(chrome).toHaveAttribute("data-visible", "false");
    expect(chrome).toHaveAttribute("aria-hidden", "true");
    expect(chrome).toHaveAttribute("inert");

    mockSidebarCollapsed = true;
    rerender(<FeatureTopBar featureId={1} projectId={1} />);

    expect(container.querySelector("[data-sidebar-collapsed-chrome]")).toBe(chrome);
    expect(chrome).toHaveAttribute("data-visible", "true");
    expect(chrome).not.toHaveAttribute("aria-hidden");
    expect(chrome).not.toHaveAttribute("inert");
  });

  it("leaves expand and settings to the rail when the sidebar is collapsed", () => {
    mockSidebarCollapsed = true;
    render(<FeatureTopBar featureId={1} projectId={1} />);
    expect(screen.queryByTitle(EXPAND_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText("Settings")).not.toBeInTheDocument();
    expect(screen.queryByText("Cadencr")).not.toBeInTheDocument();
  });

  it("shows expand and settings when collapsed without a rail", () => {
    mockSidebarCollapsed = true;
    hideRail();
    render(<FeatureTopBar featureId={1} projectId={1} />);
    expect(screen.getByTitle(EXPAND_TITLE)).toBeInTheDocument();
    expect(screen.getByText("Settings")).toBeInTheDocument();
  });

  // The classes of `SidebarHeader`. A height left to the content grew when the
  // worktree line arrived, and pushed the conversation down.
  it.each([
    { controls: "macOS", hasMacWindowControls: true, height: "h-18" },
    { controls: "other", hasMacWindowControls: false, height: "h-16" },
  ])("is as tall as the sidebar header with $controls window controls", (platform) => {
    platformMock.hasMacWindowControls = platform.hasMacWindowControls;
    const { container } = render(<FeatureTopBar featureId={1} projectId={1} />);
    expect(container.querySelector("[data-feature-header]")).toHaveClass(platform.height);
  });

  it("keeps the Mac header's expanded height when the sidebar collapses", () => {
    platformMock.hasMacWindowControls = true;
    hideRail();
    const { rerender } = render(<FeatureTopBar featureId={1} projectId={1} />);
    const header = screen
      .getByRole("heading", { name: "My Test Feature" })
      .closest("[data-feature-header]");
    const expandedClasses = header?.className;

    mockSidebarCollapsed = true;
    rerender(<FeatureTopBar featureId={1} projectId={1} />);

    expect(header?.className).toBe(expandedClasses);
    expect(screen.getByTitle(EXPAND_TITLE)).toHaveClass("size-6");
    expect(screen.getByTitle("Settings")).toHaveClass("size-6");
  });

  it("renders ModelSelector for feature settings", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<FeatureTopBar featureId={1} projectId={1} />);
    await user.click(screen.getByTitle("Feature settings"));
    expect(screen.getByTestId("model-selector")).toBeInTheDocument();
  });

  it("hides feature settings in session mode", () => {
    render(<FeatureTopBar featureId={1} projectId={1} mode="session" />);
    expect(screen.queryByTitle("Feature settings")).not.toBeInTheDocument();
    expect(screen.queryByTestId("model-selector")).not.toBeInTheDocument();
  });

  it("calls setCollapsed(false) when expand button is clicked", async () => {
    mockSidebarCollapsed = true;
    hideRail();
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<FeatureTopBar featureId={1} projectId={1} />);
    await user.click(screen.getByTitle(EXPAND_TITLE));
    expect(mockSetCollapsed).toHaveBeenCalledWith(false);
  });
});
