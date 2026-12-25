import { TAB_REPLACEMENTS_KEY } from "@/lib/plugin-tabs/tab-replacements";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient, screen, waitFor, within } from "@/test-utils";
import {
  getListThemesQueryKey,
  getPluginBundleListQueryKey,
  type PluginTabSummary,
  type Project,
} from "@/api/generated";
import type { MarketplaceListing } from "@/lib/marketplace-listings";
import {
  bundleFixture,
  installedListing,
  projectFixture,
  serviceError,
  tabFixture,
} from "./custom-tabs-fixtures";
import { PluginsSection } from "./PluginsSection";
import {
  emptyWorkspaceSettings,
  noLocalPlugins,
  renderWithQueries,
  seedQuery,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(
  unsetSettings(TAB_REPLACEMENTS_KEY),
  noLocalPlugins,
  // The create dialog reads the theme a plugin would copy.
  emptyWorkspaceSettings,
);
beforeEach(rejectApiRequests);

const mocks = vi.hoisted(() => ({
  tabs: [] as PluginTabSummary[],
  listings: {
    listings: [] as MarketplaceListing[],
    loading: false,
    error: null as unknown,
    catalogUnread: false,
  },
  features: vi.fn(),
  bundles: vi.fn(),
  projects: [] as Project[],
  /** The params the section's list was asked with. */
  listParams: [] as unknown[],
  fresh: null as PluginTabSummary | null,
  projectsFail: false,
  search: {} as Record<string, unknown>,
  navigate: vi.fn(() => Promise.resolve()),
  setEnablement: vi.fn(),
  consent: vi.fn(),
  workspace: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useSearch: ({ select }: { select: (search: Record<string, unknown>) => unknown }) =>
    select(mocks.search),
}));

vi.mock("@/hooks/useMarketplaceListings", () => ({
  useMarketplaceListings: () => mocks.listings,
}));

vi.mock("@/api/generated", async (importOriginal) => {
  const { useMutation, useQuery } = await import("@tanstack/react-query");
  const original = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...original,
    usePluginTabList: (params: unknown) => {
      mocks.listParams.push(params);
      return useQuery({ queryKey: ["/api/plugin-tabs", params], queryFn: () => mocks.tabs });
    },
    getPluginTabGetQueryOptions: (id: string) => ({
      queryKey: [`/api/plugin-tabs/${id}`],
      queryFn: () => mocks.fresh,
    }),
    useListProjects: () =>
      useQuery({
        queryKey: ["/api/projects"],
        queryFn: () => {
          if (mocks.projectsFail) throw serviceError(500, "INTERNAL", "projects unavailable");
          return mocks.projects;
        },
      }),
    usePluginBundleList: () =>
      useQuery({
        queryKey: original.getPluginBundleListQueryKey(),
        queryFn: mocks.bundles,
        retry: false,
      }),
    getListFeaturesQueryOptions: (params: unknown) => ({
      queryKey: ["/api/features", params],
      queryFn: () => mocks.features(params),
    }),
    usePluginTabSetEnablement: () => useMutation({ mutationFn: mocks.setEnablement }),
    usePluginTabConsent: () => useMutation({ mutationFn: mocks.consent }),
    usePluginTabWorkspace: () => useMutation({ mutationFn: mocks.workspace }),
    usePluginTabAuthoring: () => useMutation({ mutationFn: vi.fn() }),
  };
});

const overridden = (projectId: number, enabled: boolean) => ({
  project_overrides: [{ project_id: projectId, enabled }],
});

/** One of the page's groups, by its title. */
function group(title: string): HTMLElement {
  const found = screen.getByRole("heading", { name: title }).closest("section");
  if (!found) throw new Error(`no group ${title}`);
  return found;
}

describe("PluginsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tabs = [];
    mocks.listings = { listings: [], loading: false, error: null, catalogUnread: false };
    mocks.projects = [];
    mocks.listParams = [];
    mocks.fresh = null;
    mocks.projectsFail = false;
    mocks.search = {};
    mocks.setEnablement.mockResolvedValue(tabFixture());
    mocks.consent.mockResolvedValue(tabFixture());
  });

  it("explains plugins and offers to create one when there are none", async () => {
    render(<PluginsSection />);
    expect(await screen.findByText("No plugin made here yet")).toBeInTheDocument();
    expect(screen.getByText("Nothing installed yet.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Create plugin" })).toHaveLength(1);
  });

  it("says so when the projects could not be loaded", async () => {
    mocks.projectsFail = true;
    mocks.tabs = [tabFixture()];
    render(<PluginsSection />);
    expect(
      await screen.findByText(/Per-project choices could not be loaded.*projects unavailable/),
    ).toBeInTheDocument();
  });

  it("shows each tab's status and where it is on", async () => {
    mocks.projects = [projectFixture(1, "app"), projectFixture(2, "api")];
    mocks.tabs = [
      tabFixture(overridden(1, true)),
      tabFixture({ id: "broken", name: "Broken", status: "invalid" }),
      tabFixture({ id: "draft", name: "Draft", entry_present: false }),
      tabFixture({
        id: "everywhere",
        name: "Everywhere",
        enablement: { global: true, project: null, effective: true, consent_required: false },
      }),
    ];
    render(<PluginsSection />);

    const card = (name: string) => screen.getByRole("button", { name: new RegExp(name) });
    await screen.findByText("Changed files graph");
    expect(within(card("Changed files graph")).getByText("Ready")).toBeInTheDocument();
    expect(within(card("Broken")).getByText("Invalid")).toBeInTheDocument();
    expect(within(card("Draft")).getByText("Not built")).toBeInTheDocument();
    expect(within(card("Everywhere")).getByText("On everywhere")).toBeInTheDocument();
    expect(within(card("Draft")).getByText("Off")).toBeInTheDocument();
    // The graph overrides project 1 on, but has no consent.
    await waitFor(() =>
      expect(within(card("Changed files graph")).getByText("Needs consent")).toBeInTheDocument(),
    );
    // Every project's override comes with the one list request.
    expect(new Set(mocks.listParams.map((params) => JSON.stringify(params)))).toEqual(
      new Set([JSON.stringify({ project_overrides: true })]),
    );
  });

  it("shows a blocked tab's reason and only lets its switch go off", async () => {
    mocks.tabs = [
      tabFixture({
        managed: true,
        status: "blocked",
        blocked_reason: "Uploads repository contents",
        enablement: { global: null, project: null, effective: false, consent_required: true },
      }),
    ];
    render(<PluginsSection />);
    const card = await screen.findByRole("button", { name: /Changed files graph/, expanded: true });
    expect(within(card).getByText("Blocked")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Blocked by CadencrUploads repository contents. This version is on Cadencr's revocation list",
    );
    expect(screen.getByRole("switch", { name: /Enable in all projects/ })).toBeDisabled();
    expect(within(card).getByText("Off")).toBeInTheDocument();
  });

  it("opens a lone tab's card and leaves several closed until clicked", async () => {
    mocks.tabs = [tabFixture(), tabFixture({ id: "other", name: "Other" })];
    const { user } = render(<PluginsSection />);
    const graph = await screen.findByRole("button", { name: /Changed files graph/ });
    expect(graph).toHaveAttribute("aria-expanded", "false");
    await user.click(graph);
    expect(graph).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /Other/ })).toHaveAttribute("aria-expanded", "false");
    await user.click(graph);
    expect(graph).toHaveAttribute("aria-expanded", "false");
  });

  it("asks for consent before the global switch turns a tab on", async () => {
    mocks.tabs = [tabFixture()];
    const { user } = render(<PluginsSection />);
    await screen.findByRole("button", { name: /Changed files graph/, expanded: true });
    await user.click(screen.getByRole("switch", { name: /Enable in all projects/ }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/runs code from/)).toBeInTheDocument();
    expect(within(dialog).getByText("git:read")).toBeInTheDocument();
    expect(mocks.setEnablement).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Allow and turn on" }));
    await waitFor(() => expect(mocks.setEnablement).toHaveBeenCalled());
    expect(mocks.consent.mock.calls[0]?.[0]).toEqual({
      id: "graph",
      data: { permissions_hash: "hash-1", trusts_code: false },
    });
    expect(mocks.setEnablement.mock.calls[0]?.[0]).toEqual({
      id: "graph",
      data: { project_id: null, enabled: true },
    });
  });

  it("cancelling consent changes nothing", async () => {
    mocks.tabs = [tabFixture()];
    const { user } = render(<PluginsSection />);
    await screen.findByRole("button", { name: /Changed files graph/, expanded: true });
    await user.click(screen.getByRole("switch", { name: /Enable in all projects/ }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.consent).not.toHaveBeenCalled();
    expect(mocks.setEnablement).not.toHaveBeenCalled();
  });

  it("shows the updated permissions when the consent went stale", async () => {
    mocks.tabs = [tabFixture()];
    mocks.consent.mockRejectedValueOnce(serviceError(409, "PLUGIN_TAB_CONSENT_STALE", "changed"));
    mocks.fresh = tabFixture({ permissions: ["workspace:read"], permissions_hash: "hash-2" });
    const { user } = render(<PluginsSection />);
    await screen.findByRole("button", { name: /Changed files graph/, expanded: true });
    await user.click(screen.getByRole("switch", { name: /Enable in all projects/ }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow and turn on" }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/changed its permissions/)).toBeInTheDocument();
    expect(within(dialog).getByText("workspace:read")).toBeInTheDocument();
    expect(mocks.setEnablement).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Allow and turn on" }));
    await waitFor(() => expect(mocks.setEnablement).toHaveBeenCalled());
    expect(mocks.consent.mock.calls[1]?.[0]).toMatchObject({
      data: { permissions_hash: "hash-2", trusts_code: false },
    });
  });

  it("sets and clears a project override without consent when it is current", async () => {
    mocks.projects = [projectFixture(7, "app")];
    const consented = { global: null, project: null, effective: false, consent_required: false };
    mocks.tabs = [tabFixture({ enablement: consented, ...overridden(7, false) })];
    const { user } = render(<PluginsSection />);
    await screen.findByRole("button", { name: /Changed files graph/, expanded: true });

    const group = await screen.findByRole("radiogroup", { name: "app availability" });
    await waitFor(() =>
      expect(within(group).getByRole("radio", { name: "Off" })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    await user.click(within(group).getByRole("radio", { name: "On" }));
    await waitFor(() => expect(mocks.setEnablement).toHaveBeenCalledTimes(1));
    expect(mocks.setEnablement.mock.calls[0]?.[0]).toEqual({
      id: "graph",
      data: { project_id: 7, enabled: true },
    });
    await user.click(within(group).getByRole("radio", { name: "Inherit" }));
    await waitFor(() => expect(mocks.setEnablement).toHaveBeenCalledTimes(2));
    expect(mocks.setEnablement.mock.calls[1]?.[0]).toEqual({
      id: "graph",
      data: { project_id: 7, enabled: null },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("has one card per plugin, apart when it is installed", async () => {
    mocks.tabs = [
      tabFixture({ id: "aurora-tab", name: "Aurora tab", bundle_id: "aurora" }),
      tabFixture({ id: "notes", name: "Notes" }),
      tabFixture({ id: "nova-tab", name: "Nova tab", managed: true }),
      tabFixture({ id: "graph", name: "Graph", managed: true }),
    ];
    mocks.projects = [
      { ...projectFixture(7, "My agent"), authoring_target: "provider", plugin_id: "my-agent" },
      projectFixture(8, "app"),
    ];
    const members = [
      { kind: "tab" as const, id: "nova-tab" },
      { kind: "theme" as const, id: "nova-theme" },
    ];
    const partOf = { id: "nova", name: "Nova" };
    mocks.listings.listings = [
      installedListing("plugin", "nova", {
        name: "Nova",
        members,
      }),
      installedListing("tab", "nova-tab", { partOf }),
      installedListing("theme", "nova-theme", { partOf }),
      installedListing("tab", "graph"),
      installedListing("provider", "pi", { name: "Pi" }),
      installedListing("theme", "frost", { name: "Frost", installed: undefined }),
    ];
    const queryClient = createTestQueryClient();
    seedQuery(queryClient, getPluginBundleListQueryKey(), [
      bundleFixture({
        members: [{ kind: "tab", id: "aurora-tab", path: "tab", state: "needs_approval" }],
      }),
    ]);
    seedQuery(queryClient, getListThemesQueryKey(), [
      { id: "dusk", label: "Dusk", path: "/themes/dusk", content: "", assets: {}, issues: [] },
    ]);
    const { user } = render(<PluginsSection />, { queryClient });
    await screen.findByText("My agent");

    const here = within(group("Made here"));
    const installed = within(group("Installed"));
    for (const name of ["Aurora", "Dusk", "My agent", "Notes"]) here.getByText(name);
    for (const name of ["Graph", "Nova", "Pi"]) installed.getByText(name);
    // A part is only listed by its plugin, and an uninstalled theme not at all.
    for (const name of ["Aurora tab", "Nova tab", "app", "Frost"])
      expect(screen.queryByText(name)).not.toBeInTheDocument();

    // A plugin opens on its parts, a part on what it may do.
    await user.click(installed.getByRole("button", { name: /Nova/ }));
    expect(installed.getByText("nova-theme")).toBeInTheDocument();
    await user.click(installed.getByRole("button", { name: /nova-tab/ }));
    expect(installed.getByRole("switch", { name: /Enable in all projects/ })).toBeInTheDocument();
    await user.click(installed.getByRole("button", { name: "View in Marketplace" }));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/marketplace/$kind/$id",
      params: { kind: "plugin", id: "nova" },
    });
    // What another page sets up is one click away.
    await user.click(installed.getByRole("button", { name: "Set up Pi in Providers" }));
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "providers" },
    });
  });

  it("opens a provider's project on its latest conversation", async () => {
    mocks.projects = [
      { ...projectFixture(7, "My agent"), authoring_target: "provider", plugin_id: "my-agent" },
    ];
    mocks.features.mockResolvedValue([
      { id: 30, status: "archived" },
      { id: 31, status: "active" },
    ]);
    const { user } = render(<PluginsSection />);
    await user.click(await screen.findByRole("button", { name: "Open project" }));
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/projects/$projectId/features/$featureId",
        params: { projectId: "7", featureId: "31" },
      }),
    );
  });

  it("keeps the installed tabs when the rest cannot be read, and says why", async () => {
    mocks.tabs = [tabFixture({ managed: true })];
    mocks.listings.error = serviceError(500, "INTERNAL", "inventory unreadable");
    render(<PluginsSection />);
    expect(await screen.findByText("inventory unreadable")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Changed files graph/ })).toBeInTheDocument();
  });

  it("says a plugin is partly installed, or why its parts are on their own", async () => {
    mocks.tabs = [tabFixture({ id: "nova-tab", name: "Nova tab", managed: true })];
    const partOf = { id: "nova", name: "Nova" };
    const members = [{ kind: "tab" as const, id: "nova-tab" }];
    const nova = installedListing("plugin", "nova", { name: "Nova", members });
    mocks.listings.listings = [
      { ...nova, installed: { ...nova.installed!, partial: true } },
      installedListing("tab", "nova-tab", { partOf }),
    ];
    const { unmount } = render(<PluginsSection />);
    const card = await screen.findByRole("button", { name: /^Nova/ });
    expect(within(card).getByText("Partly installed")).toBeInTheDocument();
    unmount();

    mocks.listings = { ...mocks.listings, listings: [], catalogUnread: true };
    render(<PluginsSection />);
    expect(await screen.findByText("Nova tab")).toBeInTheDocument();
    expect(screen.getByText(/The Marketplace catalog could not be read/)).toBeInTheDocument();
  });

  it("reports local plugins that cannot be read", async () => {
    mocks.bundles.mockRejectedValue(serviceError(500, "INTERNAL", "disk unreadable"));
    renderWithQueries(unsetSettings(TAB_REPLACEMENTS_KEY), (client) =>
      seedQuery(client, getListThemesQueryKey(), []),
    )(<PluginsSection />);
    expect(await screen.findByText("disk unreadable")).toBeInTheDocument();
    expect(screen.queryByText("No plugin made here yet")).not.toBeInTheDocument();
  });

  it("opens the create dialog from action=create and drops the param", async () => {
    mocks.search = { section: "plugins", action: "create" };
    render(<PluginsSection />);
    expect(await screen.findByRole("dialog", { name: "Create plugin" })).toBeInTheDocument();
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { section: "plugins" },
      replace: true,
    });
  });
});
