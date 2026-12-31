import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import {
  usePluginBundleList,
  type PluginBundleMember,
  type PluginBundleSummary,
  type PluginTabSummary,
} from "@/api/generated";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import { render, screen, waitFor, within } from "@/test-utils";
import { bundleFixture, serviceError, tabFixture } from "./custom-tabs-fixtures";
import { LocalPluginCard } from "./LocalPluginCard";
import type { Disclosure } from "./PluginCard";
import { useCustomTabEnablement } from "./useCustomTabEnablement";
import { useOpenPluginBundleProject } from "./useOpenCustomTabProject";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => PluginBundleSummary[]>(),
  register: vi.fn(),
  workspace: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("@/api/generated", async (importOriginal) => {
  const { useMutation, useQuery } = await import("@tanstack/react-query");
  const original = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...original,
    usePluginBundleList: () =>
      useQuery({
        queryKey: original.getPluginBundleListQueryKey(),
        queryFn: mocks.list,
        retry: false,
      }),
    usePluginBundleRegisterProvider: () => useMutation({ mutationFn: mocks.register }),
    usePluginBundleWorkspace: () => useMutation({ mutationFn: mocks.workspace }),
  };
});

function part(
  kind: PluginBundleMember["kind"],
  state: PluginBundleMember["state"],
  detail?: string,
): PluginBundleMember {
  const id = `aurora-${kind}`;
  return { kind, id, path: id, state, detail };
}

const bundle = (overrides: Partial<PluginBundleSummary> = {}): PluginBundleSummary =>
  bundleFixture({
    members: [part("tab", "ready"), part("provider", "not_registered")],
    ...overrides,
  });

/** The card as the page mounts it: on the list the service answers, its parts closed. */
function Card({ tabs = [] }: { tabs?: PluginTabSummary[] }): React.JSX.Element | null {
  const { data } = usePluginBundleList();
  const enablement = useCustomTabEnablement();
  const opener = useOpenPluginBundleProject();
  const [open, setOpen] = useState<Record<string, boolean>>({ card: true });
  const disclosure = (key: string): Disclosure => ({
    expanded: open[key] ?? false,
    onExpandedChange: (expanded) => setOpen((previous) => ({ ...previous, [key]: expanded })),
  });
  const shown = data?.[0];
  if (!shown) return null;
  return (
    <LocalPluginCard
      bundle={shown}
      tabs={tabs}
      controls={{ projects: [], overridesFor: () => new Map(), enablement, opener }}
      opener={opener}
      disclosure={disclosure("card")}
      partDisclosure={disclosure}
    />
  );
}

const row = (id: string): HTMLElement => {
  const found = screen.getByText(id).closest("li");
  if (!found) throw new Error(`no row for ${id}`);
  return found;
};

describe("LocalPluginCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setDesktopBridgeOverrideForTests({ isElectron: true });
    mocks.list.mockReturnValue([bundle()]);
  });
  afterEach(clearDesktopBridgeOverrideForTests);

  it("says what each part still needs, the service's own reason first", async () => {
    mocks.list.mockReturnValue([
      bundle({
        members: [
          part("tab", "ready"),
          part("page", "needs_approval"),
          part("theme", "invalid", "`--primary` is missing"),
          part("provider", "off"),
          part("lsp", "not_supported_locally"),
        ],
      }),
    ]);
    render(<Card />);
    await screen.findByText("Aurora");
    expect(row("aurora-tab")).toHaveTextContent(/^Conversation tabaurora-tabReady$/);
    expect(row("aurora-page")).toHaveTextContent("Needs consent");
    expect(row("aurora-theme")).toHaveTextContent("Invalid`--primary` is missing");
    expect(row("aurora-provider")).toHaveTextContent("Turn it on in Settings → Providers.");
    expect(row("aurora-lsp")).toHaveTextContent("Once installed");
    expect(screen.queryByRole("button", { name: "Register" })).not.toBeInTheDocument();
  });

  it("says what only the plugin knows is wrong with a tab, closed and open", async () => {
    const tab = tabFixture({ id: "aurora-tab", name: "Aurora tab", bundle_id: "aurora" });
    const mismatch = "`plugin.json` says tab, `tab.json` says page";
    mocks.list.mockReturnValue([bundle({ members: [part("tab", "invalid", mismatch)] })]);
    render(<Card tabs={[tab]} />);
    const header = await screen.findByRole("button", { name: /^Aurora/ });
    expect(within(header).getByText("Invalid")).toBeInTheDocument();
    expect(row("aurora-tab")).toHaveTextContent(mismatch);
  });

  it("registers a provider and shows the state the service answers", async () => {
    mocks.register.mockResolvedValue(bundle({ members: [part("provider", "restart_required")] }));
    const { user } = render(<Card />);
    await user.click(await screen.findByRole("button", { name: "Register" }));
    await waitFor(() =>
      expect(within(row("aurora-provider")).getByText("Restart needed")).toBeInTheDocument(),
    );
    expect(mocks.register.mock.calls[0]?.[0]).toEqual({
      id: "aurora",
      providerId: "aurora-provider",
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "“aurora-provider” is registered",
      expect.objectContaining({ description: "Restart Cadencr to use it as an agent." }),
    );
  });

  it("does not offer to register a provider from another device", async () => {
    setDesktopBridgeOverrideForTests({ isElectron: false });
    render(<Card />);
    await screen.findByText("Aurora");
    expect(screen.queryByRole("button", { name: "Register" })).not.toBeInTheDocument();
  });

  it("shows why a provider could not be registered", async () => {
    mocks.register.mockRejectedValue(
      serviceError(409, "PROVIDER_ALREADY_INSTALLED", "already installed"),
    );
    const { user } = render(<Card />);
    await user.click(await screen.findByRole("button", { name: "Register" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.toastError.mock.calls[0]?.[0]).toContain("already installed");
  });

  it("keeps a plugin whose manifest broke, with the reasons and its project", async () => {
    mocks.list.mockReturnValue([
      bundle({
        name: "aurora",
        version: null,
        members: [],
        errors: [{ code: "MANIFEST_INVALID_JSON", message: "expected value at line 3" }],
      }),
    ]);
    render(<Card />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Problems in plugin.json");
    expect(alert).toHaveTextContent("expected value at line 3");
    expect(screen.getByRole("button", { name: "Open project" })).toBeEnabled();
  });

  it("finishes a setup that stopped half-way", async () => {
    mocks.list.mockReturnValue([bundle({ authoring_project_id: null })]);
    mocks.workspace.mockResolvedValue({ project_id: 4, feature_id: 9 });
    const { user } = render(<Card />);
    await user.click(await screen.findByRole("button", { name: "Retry setup" }));
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/projects/$projectId/features/$featureId",
        params: { projectId: "4", featureId: "9" },
      }),
    );
    expect(mocks.workspace.mock.calls[0]?.[0]).toEqual({ id: "aurora" });
  });

  it("opens a tab on its switches, and says closed what needs the user most", async () => {
    const tab = tabFixture({ id: "aurora-tab", name: "Aurora tab", bundle_id: "aurora" });
    mocks.list.mockReturnValue([bundle({ members: [part("tab", "needs_approval")] })]);
    const { user } = render(<Card tabs={[tab]} />);
    const header = await screen.findByRole("button", { name: /^Aurora/ });
    await user.click(screen.getByRole("button", { name: /aurora-tab/ }));
    expect(screen.getByRole("switch", { name: /Enable in all projects/ })).toBeInTheDocument();
    // One project for the plugin: its parts do not offer their own.
    expect(screen.getAllByRole("button", { name: "Open project" })).toHaveLength(1);
    await user.click(header);
    expect(within(header).getByText("Off")).toBeInTheDocument();
    expect(screen.queryByText("aurora-tab")).not.toBeInTheDocument();
  });
});
