import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@/test-utils";
import { uiI18n } from "@/lib/i18n/ui";
import {
  applyManagedTheme,
  catalog,
  getManagedThemeCatalog,
  getManagedTabCatalog,
  getManagedTabPolicy,
  getManagedTabs,
  pluginTabList,
  previewManagedThemePackage,
  installManagedTab,
  installManagedTheme,
  removeManagedTheme,
  updateManagedTab,
  removeManagedTab,
  getManagedThemes,
  install,
  inventory,
  remove,
  update,
  updateManagedTheme,
  type ManagedProviderInventoryEntry,
  type PluginTabSummary,
  type SignedMixedCatalog,
  type TabVersionUnavailable,
} from "@/api/generated";
import {
  serviceError,
  stagedUpdateTab,
  tabFixture,
} from "@/components/settings/custom-tabs/custom-tabs-fixtures";
import { auroraPlugin, auroraTab, signedCatalog } from "@/lib/marketplace-plugin-fixtures";
import { customInstance } from "@/api/client";
import { MarketplaceProvider } from "./MarketplaceContext";
import { MarketplaceHome } from "./MarketplaceHome";
import { PluginDetail } from "./PluginDetail";
vi.mock("@/api/client", () => ({
  customInstance: vi.fn(async (request: { url: string }) => {
    if (request.url === "/api/lsp/catalog") {
      const response = await catalog();
      return {
        index: response.index ?? null,
        verified: response.cache_status === "verified",
        recommended_versions: {},
      };
    }
    if (request.url === "/api/lsp/servers") return { servers: [] };
    throw new Error(`Unexpected LSP request: ${request.url}`);
  }),
}));
const tabMutations = vi.hoisted(() => ({
  consent: vi.fn(),
  enable: vi.fn(),
  discard: vi.fn(),
  /** One tab's summary, read again (`GET /api/plugin-tabs/{id}`). */
  read: vi.fn(),
}));

vi.mock("@/hooks/useTheme", () => ({
  useTheme: () => ({ themeId: "managed:graphite", isLoading: false }),
}));
vi.mock("@/components/SidebarContext", () => ({
  useSidebarCollapsed: () => ({ collapsed: false, setCollapsed: vi.fn() }),
}));
vi.mock("@/components/SidebarCollapsedChrome", () => ({ SidebarCollapsedChrome: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
  }) => <a href={params ? `${to}:${Object.values(params).join("/")}` : to}>{children}</a>,
}));
vi.mock("react-virtuoso", () => ({
  Virtuoso: <T,>({
    data,
    itemContent,
  }: {
    data: T[];
    itemContent: (i: number, d: T) => ReactNode;
  }) => (
    <div>
      {data.map((entry, index) => (
        <div key={index}>{itemContent(index, entry)}</div>
      ))}
    </div>
  ),
  VirtuosoGrid: <T,>({
    data,
    itemContent,
  }: {
    data: T[];
    itemContent: (i: number, d: T) => ReactNode;
  }) => (
    <div>
      {data.map((entry, index) => (
        <div key={index}>{itemContent(index, entry)}</div>
      ))}
    </div>
  ),
}));
vi.mock("@/api/generated", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const getManagedTabPolicy = vi.fn();
  return {
    getManagedTabCatalog: vi.fn(),
    getManagedTabs: vi.fn(),
    getManagedTabPolicy,
    getPluginIndicatorsQueryKey: () => ["/api/plugin-indicators"],
    useGetManagedTabPolicy: (options?: { query?: { staleTime?: number } }) =>
      useQuery({
        queryKey: ["/api/marketplace/tabs/policy"],
        queryFn: () => getManagedTabPolicy(),
        ...options?.query,
      }),
    pluginTabList: vi.fn(),
    getPluginTabGetQueryOptions: (id: string) => ({
      queryKey: [`/api/plugin-tabs/${id}`],
      queryFn: () => tabMutations.read(id),
    }),
    refreshManagedTabCatalog: vi.fn(),
    installManagedTab: vi.fn(),
    updateManagedTab: vi.fn(),
    removeManagedTab: vi.fn(),
    usePluginTabSetEnablement: () => ({ mutateAsync: tabMutations.enable }),
    usePluginTabConsent: () => ({ mutateAsync: tabMutations.consent }),
    useDiscardManagedTabUpdate: () => ({ mutateAsync: tabMutations.discard, isPending: false }),
    catalog: vi.fn(),
    inventory: vi.fn(),
    refreshCatalog: vi.fn(),
    install: vi.fn(),
    update: vi.fn(),
    enabled: vi.fn(),
    remove: vi.fn(),
    getManagedThemes: vi.fn(),
    getManagedThemeCatalog: vi.fn(),
    refreshManagedThemeCatalog: vi.fn(),
    installManagedTheme: vi.fn(),
    updateManagedTheme: vi.fn(),
    applyManagedTheme: vi.fn(),
    removeManagedTheme: vi.fn(),
    duplicateManagedTheme: vi.fn(),
    previewManagedThemePackage: vi.fn(),
    getMarketplaceTrust: vi.fn(async () => ({ status: "configured" })),
    setAsideMarketplaceTrust: vi.fn(),
    // No agent CLI in these tests: the skill and MCP surfaces stay out of the way.
    getListExtensionClisQueryKey: () => ["/api/agent-extensions/clis"],
    listExtensionClis: vi.fn(async () => ({ clis: [] })),
    getListInstalledMcpServersQueryKey: () => ["/api/agent-extensions/mcp/installed"],
    listInstalledMcpServers: vi.fn(),
    getListSkillsQueryKey: (params?: object) => ["/api/agent-extensions/skills", params],
    listSkills: vi.fn(),
    getGetMcpRegistryServerQueryKey: (params?: object) => [
      "/api/agent-extensions/mcp/registry/server",
      params,
    ],
    getMcpRegistryServer: vi.fn(),
    searchMcpRegistry: vi.fn(),
  };
});

const sha = "a".repeat(64);
const index: SignedMixedCatalog = {
  signature: { algorithm: "ed25519", key_id: "release", value: "signed-envelope" },
  signed: {
    schema_version: 2,
    generated_at: "2026-10-01T00:00:00Z",
    expires_at: "2099-01-01T00:00:00Z",
    packages: [
      ...["0.1.0", "0.2.0"].map((version) => ({
        kind: "theme",
        package: {
          theme: {
            id: "graphite",
            name: "Graphite",
            description: "Cool charcoal",
            version,
            repository: "https://github.com/cadencr/themes",
            license: "Apache-2.0",
            document_version: 1,
            distribution: { archive: "https://github.com/cadencr/themes/g.tar.gz", sha256: sha },
          },
          host: { publisher: "Cadencr", compatibility: { min_app_version: "0.13.0" } },
        },
      })),
      ...["1.0.0", "2.0.0", "3.0.0"].map((version) => ({
        kind: "provider",
        package: {
          agent: { id: "pi", name: "Pi", version, description: "An ACP agent" },
          host: {
            publisher: "Pi Co",
            compatibility: { min_app_version: "0.1.0" },
            assets: { icon: "icon.svg" },
          },
        },
      })),
    ],
  },
};
const pi: ManagedProviderInventoryEntry = {
  id: "pi",
  version: "3.0.0",
  digest: "digest",
  active_now: true,
  active_after_restart: true,
  enabled_after_restart: true,
  restart_required: false,
  history: [
    { action: "installed", sequence: 1, occurred_at: "2026-09-01T00:00:00Z", version: "3.0.0" },
  ],
  quarantine: [],
};
const control = { status: "applied" as const };
const XTERM_KEYS = [
  "background",
  "foreground",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  "selectionForeground",
  "selectionInactiveBackground",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
];
const graphiteDoc = {
  label: "Graphite",
  appearance: "dark",
  cssVars: { "--background": "#171d25" },
  xterm: Object.fromEntries(XTERM_KEYS.map((key) => [key, "#000000"])),
};

function stubBackend(providers: ManagedProviderInventoryEntry[], recommended = "2.0.0") {
  vi.mocked(catalog).mockResolvedValue({
    source_configured: true,
    cache_status: "verified",
    refreshed: true,
    used_cached_verified_catalog: false,
    recommended_versions: { pi: recommended },
    index,
  });
  vi.mocked(inventory).mockResolvedValue({
    providers,
    root: "/test",
    trust: { status: "configured" },
    blocklist: { source_configured: true, cache_status: "verified" },
    process_policy: {
      memory_limit: control,
      child_count_limit: control,
      cpu_limit: control,
      descendant_termination: control,
      default_one_shot_timeout_seconds: 60,
    },
  });
  vi.mocked(getManagedThemeCatalog).mockResolvedValue({
    verified: true,
    recommended_versions: { graphite: "0.2.0" },
    index,
  });
  vi.mocked(getManagedThemes).mockResolvedValue([graphiteEntry("0.1.0")] as never);
  vi.mocked(previewManagedThemePackage).mockResolvedValue(graphiteEntry("0.2.0").theme as never);
}

const previewFailure = {
  response: { data: { error: "Archive unreachable", code: "MANAGED_THEME_DOWNLOAD" } },
};

function graphiteEntry(version: string) {
  return {
    id: "graphite",
    name: "Graphite",
    version,
    sha256: sha,
    active: true,
    theme: {
      id: "managed:graphite",
      path: "/t",
      content: "{}",
      theme: graphiteDoc,
      issues: [],
      assets: {},
    },
  };
}

const inMarketplace = (ui: ReactNode) => render(<MarketplaceProvider>{ui}</MarketplaceProvider>);

afterEach(async () => {
  await act(() => uiI18n.changeLanguage("en"));
  uiI18n.removeResourceBundle("fr", "ui");
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getManagedTabCatalog).mockResolvedValue({
    verified: true,
    index,
    recommended_versions: {},
  });
  vi.mocked(getManagedTabs).mockResolvedValue([]);
  vi.mocked(pluginTabList).mockResolvedValue([]);
  tabMutations.consent.mockResolvedValue({});
  tabMutations.enable.mockResolvedValue({});
  tabMutations.discard.mockResolvedValue(true);
  vi.mocked(getManagedTabPolicy).mockResolvedValue({
    source_configured: false,
    cache_status: "not_configured",
  });
});

describe("plugin detail", () => {
  it("translates the selected version and retained activity without resetting the page", async () => {
    uiI18n.addResourceBundle("fr", "ui", {
      marketplace: {
        activity: { providerSaved: "{{id}} : modifications enregistrées." },
        pluginInstallPanel: {
          exactVersion: "Version exacte",
          updateVersion: "Mettre à jour vers la version {{version}}",
        },
      },
    });
    stubBackend([{ ...pi, version: "1.0.0" }]);
    vi.mocked(update).mockResolvedValue({ ...pi, version: "2.0.0" });
    const { user } = inMarketplace(<PluginDetail kind="provider" id="pi" />);
    await user.click(await screen.findByRole("button", { name: "Update to 2.0.0" }));
    const notice = await screen.findByText("pi: changes saved.");
    await user.click(screen.getByRole("button", { name: /^3\.0\.0 Cadencr/ }));
    const versionSelect = screen.getByRole("combobox", { name: "Exact version" });
    expect(versionSelect).toHaveTextContent("3.0.0");

    await act(() => uiI18n.changeLanguage("fr"));

    expect(screen.getByRole("combobox", { name: "Version exacte" })).toBe(versionSelect);
    expect(versionSelect).toHaveTextContent("3.0.0");
    expect(
      screen.getByRole("button", { name: "Mettre à jour vers la version 3.0.0" }),
    ).toBeEnabled();
    expect(screen.getByText("pi : modifications enregistrées.")).toBeVisible();
    expect(notice).toHaveTextContent("pi : modifications enregistrées.");
    expect(screen.getByText("An ACP agent")).toBeVisible();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("never offers a downgrade of a newer installed revision and installs nothing until chosen", async () => {
    stubBackend([pi], "2.0.0");
    inMarketplace(<PluginDetail kind="provider" id="pi" />);
    const primary = await screen.findByRole("button", { name: "Installed" });
    expect(primary).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Exact version" })).toHaveTextContent("3.0.0");
  });

  it("installs the recommended exact version by name, never sending the catalog", async () => {
    stubBackend([], "2.0.0");
    vi.mocked(install).mockResolvedValue({ ...pi, version: "2.0.0" });
    const { user } = inMarketplace(<PluginDetail kind="provider" id="pi" />);
    await user.click(await screen.findByRole("button", { name: "Install 2.0.0" }));
    await waitFor(() =>
      expect(install).toHaveBeenCalledWith({ provider_id: "pi", version: "2.0.0" }),
    );
    expect(await screen.findByText(/pi: changes saved/)).toBeTruthy();
  });

  it("updates a provider in one click when the recommendation is newer", async () => {
    stubBackend([{ ...pi, version: "1.0.0" }], "2.0.0");
    vi.mocked(update).mockResolvedValue({ ...pi, version: "2.0.0" });
    const { user } = inMarketplace(<PluginDetail kind="provider" id="pi" />);
    await user.click(await screen.findByRole("button", { name: "Update to 2.0.0" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("pi", { version: "2.0.0" }));
  });

  it("removes only after confirmation, and keeps the dialog open with the error on failure", async () => {
    stubBackend([pi]);
    vi.mocked(remove).mockRejectedValue({
      response: { data: { error: "Provider is busy", code: "MANAGED_PROVIDER_BUSY" } },
    });
    const { user } = inMarketplace(<PluginDetail kind="provider" id="pi" />);
    await user.click(await screen.findByRole("button", { name: "Remove Pi…" }));
    expect(remove).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await within(dialog).findByText("MANAGED_PROVIDER_BUSY: Provider is busy")).toBeTruthy();
  });

  it("shows the theme on screen as in use and paints its stage from the installed document", async () => {
    stubBackend([]);
    vi.mocked(getManagedThemeCatalog).mockResolvedValue({
      verified: true,
      recommended_versions: { graphite: "0.1.0" },
      index,
    });
    inMarketplace(<PluginDetail kind="theme" id="graphite" />);
    expect(await screen.findByRole("button", { name: "In use" })).toBeDisabled();
    expect(document.querySelector(".mp-stage:not([data-unpainted])")).toBeTruthy();
    expect(applyManagedTheme).not.toHaveBeenCalled();
    expect(previewManagedThemePackage).not.toHaveBeenCalled();
  });

  it("paints an uninstalled theme from its preview without a click, and retries a failure", async () => {
    stubBackend([]);
    vi.mocked(getManagedThemes).mockResolvedValue([]);
    vi.mocked(previewManagedThemePackage).mockRejectedValueOnce(previewFailure);
    const { user } = inMarketplace(<PluginDetail kind="theme" id="graphite" />);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "MANAGED_THEME_DOWNLOAD: Archive unreachable",
    );
    await user.click(screen.getByRole("button", { name: "Retry preview" }));
    expect(await screen.findByText("Preview of 0.2.0 — not installed")).toBeTruthy();
    expect(previewManagedThemePackage).toHaveBeenCalledTimes(2);
  });

  it("previews nothing from an unverified theme catalog", async () => {
    stubBackend([]);
    vi.mocked(getManagedThemes).mockResolvedValue([]);
    vi.mocked(getManagedThemeCatalog).mockResolvedValue({
      verified: false,
      recommended_versions: { graphite: "0.2.0" },
      index,
    });
    inMarketplace(<PluginDetail kind="theme" id="graphite" />);
    expect(await screen.findByText("No preview available")).toBeTruthy();
    expect(previewManagedThemePackage).not.toHaveBeenCalled();
  });

  it("offers a pending update consistently: select, action and stage name the same version", async () => {
    stubBackend([]);
    vi.mocked(updateManagedTheme).mockResolvedValue({} as never);
    const { user } = inMarketplace(<PluginDetail kind="theme" id="graphite" />);
    await user.click(await screen.findByRole("button", { name: "Update to 0.2.0" }));
    expect(screen.getByRole("combobox", { name: "Exact version" })).toHaveTextContent("0.2.0");
    expect(await screen.findByText("Preview of 0.2.0 — not installed")).toBeTruthy();
    expect(previewManagedThemePackage).toHaveBeenCalledWith(
      { theme_id: "graphite", version: "0.2.0" },
      expect.anything(),
    );
    await waitFor(() =>
      expect(updateManagedTheme).toHaveBeenCalledWith("graphite", {
        theme_id: "graphite",
        version: "0.2.0",
      }),
    );
  });
});

describe("marketplace home", () => {
  it("reapplies a mounted search when localized kind names change", async () => {
    uiI18n.addResourceBundle("fr", "ui", {
      marketplace: {
        kinds: { theme: { label: "Thème", plural: "Thèmes" } },
        marketplaceHome: { searchTheMarketplace: "Rechercher sur la Marketplace" },
      },
    });
    stubBackend([]);
    const onChange = vi.fn();
    inMarketplace(
      <MarketplaceHome view="discover" kind="theme" query="thème" onChange={onChange} />,
    );
    expect(await screen.findByText("Nothing matches")).toBeVisible();
    const search = screen.getByRole("textbox", { name: "Search the marketplace" });
    const filter = screen.getByRole("button", { name: "Themes 0" });
    expect(filter).toHaveAttribute("aria-pressed", "true");

    await act(() => uiI18n.changeLanguage("fr"));

    expect(screen.getByRole("textbox", { name: "Rechercher sur la Marketplace" })).toBe(search);
    expect(search).toHaveValue("thème");
    expect(screen.getByRole("button", { name: "Thèmes 1" })).toBe(filter);
    expect(filter).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: /Graphite.*Cool charcoal/ })).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(["installed", "updates"] as const)(
    "does not mistake filtered %s for an empty library",
    async (view) => {
      stubBackend([{ ...pi, version: "1.0.0" }], "2.0.0");
      inMarketplace(
        <MarketplaceHome view={view} kind="all" query="no-match-at-all" onChange={vi.fn()} />,
      );
      expect(
        await screen.findByText(
          view === "updates"
            ? "No updates match your search"
            : "No installed plugins match your search",
        ),
      ).toBeTruthy();
      expect(screen.queryByText("Everything is up to date")).toBeNull();
      expect(screen.queryByText("Nothing installed from the marketplace yet")).toBeNull();
    },
  );

  it("confirms no updates only with verified catalogs", async () => {
    stubBackend([pi], "2.0.0");
    vi.mocked(getManagedThemes).mockResolvedValue([graphiteEntry("0.2.0")] as never);
    inMarketplace(<MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByText("Everything is up to date")).toBeTruthy();
  });

  it("does not claim nothing is installed when an inventory fails", async () => {
    stubBackend([]);
    vi.mocked(getManagedThemes).mockRejectedValue(new Error("Inventory unavailable"));
    inMarketplace(<MarketplaceHome view="installed" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByText("Installed plugins could not be loaded")).toBeTruthy();
    expect(screen.queryByText("Nothing installed from the marketplace yet")).toBeNull();
  });

  it("does not claim updates are current without configured catalogs", async () => {
    stubBackend([]);
    vi.mocked(catalog).mockResolvedValue({
      source_configured: false,
      cache_status: "missing",
      refreshed: false,
      used_cached_verified_catalog: false,
    });
    vi.mocked(getManagedThemeCatalog).mockResolvedValue({
      verified: false,
      recommended_versions: {},
    });
    inMarketplace(<MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByText("Updates could not be determined")).toBeTruthy();
    expect(screen.queryByText("Everything is up to date")).toBeNull();
  });

  it("does not claim updates are current when a catalog request fails", async () => {
    stubBackend([pi], "2.0.0");
    vi.mocked(getManagedThemes).mockResolvedValue([graphiteEntry("0.2.0")] as never);
    vi.mocked(catalog).mockRejectedValue(new Error("Catalog unavailable"));
    inMarketplace(<MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByText("Updates could not be determined")).toBeTruthy();
    expect(screen.queryByText("Everything is up to date")).toBeNull();
  });

  it("counts updates and lists them with a direct exact-version update", async () => {
    stubBackend([{ ...pi, version: "1.0.0" }], "2.0.0");
    const onChange = vi.fn();
    inMarketplace(<MarketplaceHome view="updates" kind="all" query="" onChange={onChange} />);
    expect(await screen.findByRole("button", { name: "Update to 2.0.0" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update to 0.2.0" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Updates 2/ })).toBeTruthy();
  });

  it("updates everything in turn at the exact recommended versions", async () => {
    stubBackend([{ ...pi, version: "1.0.0" }], "2.0.0");
    vi.mocked(updateManagedTheme).mockResolvedValue(graphiteEntry("0.2.0") as never);
    vi.mocked(update).mockResolvedValue({ ...pi, version: "2.0.0" });
    const { user } = inMarketplace(
      <MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Update all 2" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("pi", { version: "2.0.0" }));
    expect(updateManagedTheme).toHaveBeenCalledWith("graphite", {
      theme_id: "graphite",
      version: "0.2.0",
    });
    expect(vi.mocked(updateManagedTheme).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(update).mock.invocationCallOrder[0],
    );
  });

  it("stops update-all at the first failure and says why", async () => {
    stubBackend([{ ...pi, version: "1.0.0" }], "2.0.0");
    vi.mocked(updateManagedTheme).mockRejectedValue({
      response: { data: { error: "Archive digest mismatch", code: "THEME_DIGEST_MISMATCH" } },
    });
    const { user } = inMarketplace(
      <MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Update all 2" }));
    expect(
      await screen.findByText("Update all stopped: THEME_DIGEST_MISMATCH: Archive digest mismatch"),
    ).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });

  it("shows type shelves with honest copy and no invented ranking", async () => {
    stubBackend([]);
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: /Themes/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Providers/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Showcase" })).toBeTruthy();
    expect(screen.queryByText(/featured|popular|trending/i)).toBeNull();
  });

  it("loads shelf previews by itself and keeps a tile's failure quiet", async () => {
    stubBackend([]);
    vi.mocked(getManagedThemes).mockResolvedValue([]);
    vi.mocked(previewManagedThemePackage).mockRejectedValue(previewFailure);
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    const shelf = await screen.findByRole("region", { name: /Themes/ });
    expect(await within(shelf).findByText(/Archive unreachable/)).toBeTruthy();
    expect(within(shelf).queryByRole("alert")).toBeNull();
    expect(within(shelf).queryByRole("button", { name: "Retry preview" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Preview/ })).toBeNull();
  });

  it("says when no verified catalog is available, keeping installed reachable", async () => {
    stubBackend([pi]);
    vi.mocked(getManagedTabCatalog).mockResolvedValue({
      verified: false,
      index: null,
      recommended_versions: {},
    });
    vi.mocked(catalog).mockResolvedValue({
      source_configured: false,
      cache_status: "missing",
      refreshed: false,
      used_cached_verified_catalog: false,
    });
    vi.mocked(getManagedThemeCatalog).mockResolvedValue({
      verified: false,
      recommended_versions: {},
    });
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByText("No verified catalog right now")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Installed 2/ })).toBeTruthy();
  });

  describe("in a build without a catalog feed", () => {
    // The service answers 200 with these shapes when no feed URL is compiled in.
    function stubUnconfigured() {
      stubBackend([]);
      vi.mocked(catalog).mockResolvedValue({
        source_configured: false,
        cache_status: "missing",
        refreshed: false,
        used_cached_verified_catalog: false,
        error_code: "MANAGED_CATALOG_SOURCE_NOT_CONFIGURED",
        error: "managed provider catalog source is not configured in this build",
      });
      const unconfigured = {
        verified: false,
        index: null,
        recommended_versions: {},
        error:
          "marketplace catalog source is not configured; verified cache unavailable: os error 2",
      };
      vi.mocked(getManagedThemeCatalog).mockResolvedValue(unconfigured);
      vi.mocked(getManagedTabCatalog).mockResolvedValue(unconfigured);
    }

    it("says so once, calmly, with no retry and no error notices", async () => {
      stubUnconfigured();
      inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
      expect(await screen.findByText("The catalog isn't available in this build")).toBeTruthy();
      expect(screen.queryByText("No verified catalog right now")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(/not configured/i)).toBeNull();
    });

    it("does not report updates as unknown or current", async () => {
      stubUnconfigured();
      inMarketplace(<MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />);
      expect(await screen.findByText("Updates aren't available in this build")).toBeTruthy();
      expect(screen.queryByText("Updates could not be determined")).toBeNull();
      expect(screen.queryByText("Everything is up to date")).toBeNull();
    });
  });
});

const binaryTarget = (version: string, platform: string) => ({
  archive: `https://github.com/acme/tabs/releases/download/v${version}/backend-${platform}.tar.gz`,
  sha256: sha,
  size: 10,
  cmd: `bin/${platform}/graph`,
  executable_sha256: sha,
  executable_size: 20,
});
const tabEntry = (version: string, platforms?: string[], protocol = 1) => ({
  kind: "tab",
  package: {
    tab: {
      id: "graph",
      name: "Files graph",
      description: "Explore changed files",
      version,
      repository: "https://github.com/acme/tabs",
      license: "MIT",
      api_version: 1,
      ...(platforms
        ? { backend: { protocol, reasoning: "Reads which processes hold files open." } }
        : {}),
      distribution: {
        archive: `https://github.com/acme/tabs/releases/download/v${version}/tab.tar.gz`,
        sha256: sha,
        ...(platforms
          ? { binary: Object.fromEntries(platforms.map((p) => [p, binaryTarget(version, p)])) }
          : {}),
      },
    },
    host: { publisher: "acme", compatibility: { min_app_version: "0.13.0" } },
  },
});
function stubTabs(installed = false) {
  stubBackend([]);
  const tabIndex = {
    ...index,
    signed: { ...index.signed, packages: [tabEntry("1.0.0"), tabEntry("1.1.0")] },
  };
  vi.mocked(getManagedTabCatalog).mockResolvedValue({
    index: tabIndex,
    verified: true,
    recommended_versions: { graph: "1.1.0" },
  });
  if (installed) {
    vi.mocked(getManagedTabs).mockResolvedValue([
      { id: "graph", name: "Files graph", version: "1.0.0", error: null },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([
      tabFixture({ id: "graph", name: "Files graph", managed: true }),
    ]);
  }
  return tabIndex;
}
describe("custom tabs in the marketplace", () => {
  it("requires accepted consent before enabling an installed tab", async () => {
    stubTabs(true);
    let confirmConsent!: () => void;
    tabMutations.consent.mockReturnValue(
      new Promise<void>((resolve) => {
        confirmConsent = resolve;
      }),
    );
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Enable" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(tabMutations.consent).not.toHaveBeenCalled();
    expect(tabMutations.enable).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Enable" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow and turn on" }),
    );
    expect(tabMutations.consent).toHaveBeenCalledWith({
      id: "graph",
      data: { permissions_hash: "hash-1", trusts_code: false },
    });
    expect(tabMutations.enable).not.toHaveBeenCalled();
    confirmConsent();
    await waitFor(() =>
      expect(tabMutations.enable).toHaveBeenCalledWith({
        id: "graph",
        data: { project_id: null, enabled: true },
      }),
    );
  });

  it("reviews changed permissions without changing the saved enablement switch", async () => {
    stubTabs(true);
    vi.mocked(pluginTabList).mockResolvedValue([
      tabFixture({
        id: "graph",
        name: "Files graph",
        managed: true,
        permissions_hash: "updated-permissions",
        enablement: { global: true, project: null, effective: false, consent_required: true },
      }),
    ]);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Review permissions" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Allow" }),
    );
    await waitFor(() =>
      expect(tabMutations.consent).toHaveBeenCalledWith({
        id: "graph",
        data: { permissions_hash: "updated-permissions", trusts_code: false },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(tabMutations.enable).not.toHaveBeenCalled();
  });

  it("installs an exact tab version by name, never sending the catalog", async () => {
    stubTabs();
    vi.mocked(installManagedTab).mockResolvedValue({
      id: "graph",
      name: "Files graph",
      version: "1.1.0",
      error: null,
    });
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    await waitFor(() =>
      expect(installManagedTab).toHaveBeenCalledWith({
        tab_id: "graph",
        version: "1.1.0",
      }),
    );
    expect(install).not.toHaveBeenCalled();
    expect(await screen.findByText("graph: install confirmed by Cadencr.")).toBeInTheDocument();
    // Where a tab is on is a choice (every project, or some): nothing opens by itself.
    expect(tabMutations.read).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("updates a tab without sending it to the provider or theme endpoints", async () => {
    stubTabs(true);
    vi.mocked(updateManagedTab).mockResolvedValue({
      id: "graph",
      name: "Files graph",
      version: "1.1.0",
      error: null,
    });
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Update to 1.1.0" }));
    await waitFor(() =>
      expect(updateManagedTab).toHaveBeenCalledWith("graph", {
        tab_id: "graph",
        version: "1.1.0",
      }),
    );
    expect(updateManagedTheme).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
  it("removes a tab only after confirmation", async () => {
    stubTabs(true);
    vi.mocked(removeManagedTab).mockResolvedValue(true);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Remove Files graph…" }));
    expect(removeManagedTab).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeManagedTab).toHaveBeenCalledWith("graph"));
  });
});

const ticketsSummary = (enablement: Partial<PluginTabSummary["enablement"]> = {}) =>
  tabFixture({
    id: "tickets",
    name: "Tickets",
    managed: true,
    page: { label: "Tickets" },
    enablement: {
      global: null,
      project: null,
      effective: false,
      consent_required: true,
      ...enablement,
    },
  });

/** The Tickets page in the catalog; `installed` is the version already here. */
function stubPage(installed?: string) {
  stubBackend([]);
  const entry = (version: string) => {
    const { package: body } = tabEntry(version);
    return {
      kind: "page",
      package: { ...body, tab: { ...body.tab, id: "tickets", name: "Tickets" } },
    };
  };
  vi.mocked(getManagedTabCatalog).mockResolvedValue({
    index: { ...index, signed: { ...index.signed, packages: [entry("1.0.0"), entry("1.1.0")] } },
    verified: true,
    recommended_versions: { tickets: "1.1.0" },
  });
  if (installed) putPage(installed, ticketsSummary());
}

/** What the service lists once the page is in. */
function putPage(version: string, summary: PluginTabSummary) {
  const entry = { id: "tickets", name: "Tickets", version, error: null };
  vi.mocked(getManagedTabs).mockResolvedValue([entry]);
  vi.mocked(pluginTabList).mockResolvedValue([summary]);
  tabMutations.read.mockResolvedValue(summary);
  return entry;
}

async function allowDialog(user: ReturnType<typeof inMarketplace>["user"], name: string) {
  const dialog = await screen.findByRole("dialog", { name: `Allow “${name}”?` });
  await user.click(within(dialog).getByRole("button", { name: "Allow and turn on" }));
}

describe("custom pages in the marketplace", () => {
  const installPage = async (summary = ticketsSummary()) => {
    stubPage();
    vi.mocked(installManagedTab).mockImplementation(async () => putPage("1.1.0", summary));
    const view = inMarketplace(<PluginDetail kind="page" id="tickets" />);
    await view.user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    return view;
  };

  it("asks for a page's consent as soon as it is installed, then turns it on", async () => {
    const { user } = await installPage();
    const dialog = await screen.findByRole("dialog", { name: "Allow “Tickets”?" });
    const allow = within(dialog).getByRole("button", { name: "Allow and turn on" });
    // It opened by itself: a key pressed for something else must not accept it.
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(tabMutations.consent).not.toHaveBeenCalled();
    expect(tabMutations.enable).not.toHaveBeenCalled();
    await user.click(allow);
    await waitFor(() =>
      expect(tabMutations.enable).toHaveBeenCalledWith({
        id: "tickets",
        data: { project_id: null, enabled: true },
      }),
    );
    expect(tabMutations.consent).toHaveBeenCalledWith({
      id: "tickets",
      data: { permissions_hash: "hash-1", trusts_code: false },
    });
  });

  it("leaves a declined page installed and off, with Enable to ask again", async () => {
    const { user } = await installPage();
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Installed" })).toBeDisabled();
    expect(tabMutations.consent).not.toHaveBeenCalled();
    expect(tabMutations.enable).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Enable" }));
    expect(await screen.findByRole("dialog", { name: "Allow “Tickets”?" })).toBeInTheDocument();
  });

  it("asks although the user has left the page's details meanwhile", async () => {
    stubPage();
    let finish = () => {};
    vi.mocked(installManagedTab).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(putPage("1.1.0", ticketsSummary()));
        }),
    );
    const view = inMarketplace(<PluginDetail kind="page" id="tickets" />);
    await view.user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    await waitFor(() => expect(installManagedTab).toHaveBeenCalled());
    view.rerender(<MarketplaceProvider>elsewhere in the marketplace</MarketplaceProvider>);
    act(() => finish());
    await allowDialog(view.user, "Tickets");
    await waitFor(() => expect(tabMutations.enable).toHaveBeenCalledTimes(1));
  });

  it.each([
    { consent: "still holds", consent_required: false },
    { consent: "no longer covers it", consent_required: true },
  ])("keeps a page turned off before it was removed when its consent $consent", async (given) => {
    await installPage(ticketsSummary({ global: false, consent_required: given.consent_required }));
    expect(await screen.findByRole("button", { name: "Enable" })).toBeEnabled();
    await waitFor(() => expect(tabMutations.read).toHaveBeenCalledWith("tickets"));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(tabMutations.enable).not.toHaveBeenCalled();
  });

  it("does not ask when the install failed", async () => {
    stubPage();
    vi.mocked(installManagedTab).mockRejectedValue(
      serviceError(502, "PLUGIN_TAB_DOWNLOAD", "Archive unreachable"),
    );
    const { user } = inMarketplace(<PluginDetail kind="page" id="tickets" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    expect(await screen.findByText(/Archive unreachable/)).toBeInTheDocument();
    expect(tabMutations.read).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not ask when an installed page is opened or updated", async () => {
    stubPage("1.0.0");
    vi.mocked(updateManagedTab).mockImplementation(async () => putPage("1.1.0", ticketsSummary()));
    const { user } = inMarketplace(<PluginDetail kind="page" id="tickets" />);
    const update = await screen.findByRole("button", { name: "Update to 1.1.0" });
    expect(await screen.findByRole("button", { name: "Enable" })).toBeEnabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(update);
    expect(await screen.findByText("tickets: update confirmed by Cadencr.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Installed" })).toBeDisabled();
    expect(tabMutations.read).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

function stubBackendTabs(
  platforms: string[],
  recommended: Record<string, string>,
  packages = [tabEntry("1.0.0", platforms), tabEntry("1.1.0", platforms)],
  /** The service's verdict on what does not install here, by version. */
  unavailable: Record<string, TabVersionUnavailable> = {},
) {
  stubBackend([]);
  const tabIndex = { ...index, signed: { ...index.signed, packages } };
  vi.mocked(getManagedTabCatalog).mockResolvedValue({
    index: tabIndex,
    verified: true,
    host_platform: "darwin-aarch64",
    recommended_versions: recommended,
    unavailable_versions: { graph: unavailable },
  });
  return tabIndex;
}

describe("custom tabs with a native backend in the marketplace", () => {
  it("says before install that the tab runs native code, why, and where", async () => {
    stubBackendTabs(["darwin-aarch64", "linux-x86_64"], { graph: "1.1.0" });
    inMarketplace(<PluginDetail kind="tab" id="graph" />);
    expect(await screen.findByText("Runs native code with your rights")).toBeInTheDocument();
    expect(screen.getByText("Reads which processes hold files open.")).toBeInTheDocument();
    expect(
      screen.getByText(/ships for macOS \(Apple silicon\) and Linux \(x86-64\)/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/existing sandbox/)).toBeNull();
    expect(screen.getByRole("button", { name: "Install 1.1.0" })).toBeEnabled();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("warns about the native code of the version it would install, not another one", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.0.0" }, [
      tabEntry("1.0.0"),
      tabEntry("1.1.0", ["darwin-aarch64"]),
    ]);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    expect(await screen.findByRole("button", { name: "Install 1.0.0" })).toBeEnabled();
    expect(screen.queryByText("Runs native code with your rights")).toBeNull();
    const versions = screen.getByRole("heading", { name: /Versions/ }).closest("section");
    if (!(versions instanceof HTMLElement)) throw new Error("no versions section");
    await user.click(within(versions).getByRole("button", { name: /1\.1\.0/ }));
    expect(await screen.findByText("Runs native code with your rights")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install 1.1.0" })).toBeEnabled();
  });

  it("says a version whose backend protocol is newer needs a newer Cadencr", async () => {
    stubBackendTabs(
      ["darwin-aarch64"],
      {},
      [tabEntry("1.0.0", ["darwin-aarch64"], 1), tabEntry("2.0.0", ["darwin-aarch64"], 7)],
      { "2.0.0": "protocol" },
    );
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    const versions = (await screen.findByRole("heading", { name: /Versions/ })).closest("section");
    if (!(versions instanceof HTMLElement)) throw new Error("no versions section");
    await user.click(within(versions).getByRole("button", { name: /2\.0\.0/ }));
    expect(await screen.findByRole("button", { name: "Needs a newer Cadencr" })).toBeDisabled();
    expect(screen.getByText(/speaks protocol 7, which this Cadencr doesn/)).toBeInTheDocument();
    await user.click(within(versions).getByRole("button", { name: /1\.0\.0/ }));
    expect(await screen.findByRole("button", { name: "Install 1.0.0" })).toBeEnabled();
  });

  it("refuses to offer a tab whose backend has no build for this platform", async () => {
    stubBackendTabs(["linux-x86_64"], {}, undefined, { "1.0.0": "platform", "1.1.0": "platform" });
    inMarketplace(<PluginDetail kind="tab" id="graph" />);
    const button = await screen.findByRole("button", { name: "Not available on this platform" });
    expect(button).toBeDisabled();
    expect(
      screen.getByText(/its native backend ships for Linux \(x86-64\) only/),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Not available on this platform").length).toBeGreaterThan(1);
    expect(installManagedTab).not.toHaveBeenCalled();
  });

  it("explains a platform refusal from Cadencr and reloads the catalog", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(installManagedTab).mockRejectedValue(
      serviceError(409, "MANAGED_TAB_PLATFORM_UNSUPPORTED", "no backend for this platform"),
    );
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    expect(
      await screen.findByText(/Not available on this platform: its native backend ships/),
    ).toBeInTheDocument();
    await waitFor(() => expect(getManagedTabCatalog).toHaveBeenCalledTimes(2));
    // A refusal is a known outcome: one error line with its code, never a green
    // check, and no extra "not confirmed" notice beside it.
    const banner = await screen.findByText(/Custom tabs · graph: MANAGED_TAB_PLATFORM_UNSUPPORTED/);
    expect(banner.closest("p")).toHaveAttribute("role", "alert");
    expect(screen.queryByText(/the change was not confirmed/)).toBeNull();
  });

  it("says the change was not confirmed when the outcome is unknown", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(installManagedTab).mockRejectedValue(new Error("socket hang up"));
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    const notice = await screen.findByText(/graph: the change was not confirmed/);
    expect(notice.closest("p")).toHaveAttribute("role", "alert");
    expect(notice.closest("p")).toHaveClass("text-destructive");
  });

  it("never offers a version Cadencr's revocation list blocks here", async () => {
    stubBackendTabs(["darwin-aarch64"], {});
    vi.mocked(getManagedTabCatalog).mockResolvedValue({
      index: {
        ...index,
        signed: { ...index.signed, packages: [tabEntry("1.0.0"), tabEntry("1.1.0")] },
      },
      verified: true,
      recommended_versions: {},
      blocked_versions: { graph: { "1.0.0": "Uploads repository contents", "1.1.0": "Same." } },
    });
    vi.mocked(getManagedTabs).mockResolvedValue([
      {
        id: "graph",
        name: "Files graph",
        version: "1.0.0",
        blocked: "Uploads repository contents",
      },
    ]);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    const versions = (await screen.findByRole("heading", { name: /Versions/ })).closest("section");
    if (!(versions instanceof HTMLElement)) throw new Error("no versions section");
    expect(within(versions).getAllByText("Blocked")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Update to/ })).toBeNull();
    await user.click(within(versions).getByRole("button", { name: /1\.1\.0/ }));
    expect(await screen.findByRole("button", { name: "Blocked by Cadencr" })).toBeDisabled();
    expect(
      screen.getByText(
        "Version 1.1.0 is on Cadencr's revocation list: Same. Choose another version.",
      ),
    ).toBeInTheDocument();
    expect(updateManagedTab).not.toHaveBeenCalled();
  });

  it("asks for a review of a staged update instead of downloading it again", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(getManagedTabs).mockResolvedValue([
      { id: "graph", name: "Files graph", version: "1.0.0", pending_version: "1.1.0" },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([
      stagedUpdateTab({
        id: "graph",
        name: "Files graph",
        version: "1.0.0",
        pending_update: {
          version: "1.1.0",
          permissions_hash: "hash-staged",
          access_level: "ui",
          permissions: ["git:read"],
          network: { allowed_origins: [], user_origins: [], secret_origins: [], reasoning: null },
          commands: [],
          backend: null,
        },
      }),
    ]);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    expect(await screen.findByRole("button", { name: "Update 1.1.0 staged" })).toBeDisabled();
    expect(screen.getByText("Review update 1.1.0")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review permissions" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Allow and update" }));
    expect(tabMutations.consent).toHaveBeenCalledWith({
      id: "graph",
      data: { permissions_hash: "hash-staged", trusts_code: false },
    });
    expect(updateManagedTab).not.toHaveBeenCalled();
  });

  it("keeps the current version by discarding the staged update", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(getManagedTabs).mockResolvedValue([
      { id: "graph", name: "Files graph", version: "1.0.0", pending_version: "1.1.0" },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([
      stagedUpdateTab({ id: "graph", name: "Files graph", version: "1.0.0" }),
    ]);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Keep current version" }));
    await waitFor(() => expect(tabMutations.discard).toHaveBeenCalledWith({ id: "graph" }));
    expect(tabMutations.consent).not.toHaveBeenCalled();
  });
});

describe("blocked custom tabs in the marketplace", () => {
  const blockedSummary = () =>
    tabFixture({
      id: "graph",
      name: "Files graph",
      managed: true,
      status: "blocked",
      blocked_reason: "Uploads repository contents",
      enablement: { global: null, project: null, effective: false, consent_required: true },
    });

  it("says why an installed tab is blocked, keeps Enable off and Remove available", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(getManagedTabs).mockResolvedValue([
      {
        id: "graph",
        name: "Files graph",
        version: "1.0.0",
        blocked: "Uploads repository contents",
      },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([blockedSummary()]);
    inMarketplace(<PluginDetail kind="tab" id="graph" />);
    expect(await screen.findByText("Blocked")).toBeInTheDocument();
    expect(screen.getByRole("alert", { name: "" })).toHaveTextContent(
      "Blocked by Cadencr: Uploads repository contents. This version is on Cadencr's revocation list, so it can't be turned on, opened or run its backend.",
    );
    expect(screen.getByRole("button", { name: "Enable" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove Files graph…" })).toBeEnabled();
  });

  it("still lets a blocked tab that is on be switched off", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.0.0" });
    vi.mocked(getManagedTabs).mockResolvedValue([
      { id: "graph", name: "Files graph", version: "1.0.0", blocked: "Revoked" },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([
      tabFixture({
        ...blockedSummary(),
        enablement: { global: true, project: null, effective: false, consent_required: false },
      }),
    ]);
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Disable" }));
    await waitFor(() =>
      expect(tabMutations.enable).toHaveBeenCalledWith({
        id: "graph",
        data: { project_id: null, enabled: false },
      }),
    );
  });

  it("lists a blocked tab as blocked in Installed", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.0.0" });
    vi.mocked(getManagedTabs).mockResolvedValue([
      {
        id: "graph",
        name: "Files graph",
        version: "1.0.0",
        blocked: "Uploads repository contents",
      },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([blockedSummary()]);
    inMarketplace(<MarketplaceHome view="installed" kind="all" query="" onChange={vi.fn()} />);
    expect(
      await screen.findByText("Blocked by Cadencr: Uploads repository contents"),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "MANAGED_TAB_BLOCKED",
      "graph 1.1.0 is revoked",
      /Not installed: graph 1.1.0 is revoked. This version is on Cadencr's revocation list/,
    ],
    [
      "MANAGED_TAB_POLICY_UNAVAILABLE",
      "stale",
      /couldn't check its revocation list, so nothing was installed/,
    ],
  ])("explains an install refused with %s in place", async (code, message, copy) => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(installManagedTab).mockRejectedValue(serviceError(409, code, message));
    const { user } = inMarketplace(<PluginDetail kind="tab" id="graph" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.1.0" }));
    expect(await screen.findByText(copy)).toBeInTheDocument();
  });

  it("says whether the revocation list that gates native code is current", async () => {
    stubBackendTabs(["darwin-aarch64"], { graph: "1.1.0" });
    vi.mocked(getManagedTabPolicy).mockResolvedValue({
      source_configured: true,
      cache_status: "stale",
      detail: "the feed could not be reached",
    });
    inMarketplace(<PluginDetail kind="tab" id="graph" />);
    expect(
      await screen.findByText(
        /Revocation list not reachable — native code won't start until it is/,
      ),
    ).toBeInTheDocument();
  });
});

function platformProvider(id: string, name: string, platform: string) {
  return {
    kind: "provider",
    package: {
      agent: {
        id,
        name,
        version: "1.0.0",
        description: `${name} agent`,
        distribution: { binary: { [platform]: { archive: `https://x/${id}.tgz`, cmd: "bin/a" } } },
      },
      host: {
        publisher: "Acme",
        compatibility: { min_app_version: "0.1.0" },
        assets: { icon: "icon.svg" },
      },
    },
  };
}

/** A catalog served to a service whose host platform is `host` (absent: unknown). */
function stubPlatformCatalog(host: string | null, installed: ManagedProviderInventoryEntry[] = []) {
  stubBackend(installed);
  const providers = [
    { id: "macagent", platform: "darwin-aarch64" },
    { id: "linuxagent", platform: "linux-x86_64" },
  ];
  const platformIndex = {
    ...index,
    signed: {
      ...index.signed,
      packages: [
        platformProvider("macagent", "Macagent", "darwin-aarch64"),
        platformProvider("linuxagent", "Linuxagent", "linux-x86_64"),
      ],
    },
  };
  // The service's verdict: no build for the host (or a host with no name) is "platform".
  const unavailable = Object.fromEntries(
    providers
      .filter((provider) => provider.platform !== host)
      .map((provider) => [provider.id, { "1.0.0": "platform" as const }]),
  );
  vi.mocked(catalog).mockResolvedValue({
    source_configured: true,
    cache_status: "verified",
    refreshed: true,
    used_cached_verified_catalog: false,
    recommended_versions: {},
    unavailable_versions: unavailable,
    index: platformIndex,
  });
}

describe("platform filtering in the marketplace", () => {
  it("lists the macOS provider and hides the Linux-only one for an Apple silicon host", async () => {
    stubPlatformCatalog("darwin-aarch64");
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    expect((await screen.findAllByText("Macagent")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Linuxagent")).toBeNull();
    expect(screen.getByText(/^\d+ plugins?/).textContent).toMatch(/^2 plugins/);
  });

  it("lists the Linux provider and hides the macOS-only one for a Linux host", async () => {
    stubPlatformCatalog("linux-x86_64");
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    expect((await screen.findAllByText("Linuxagent")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Macagent")).toBeNull();
  });

  it("hides every provider when the host platform has no registry name", async () => {
    stubPlatformCatalog(null);
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    await screen.findByText(/^\d+ plugins?/);
    expect(screen.queryByText("Macagent")).toBeNull();
    expect(screen.queryByText("Linuxagent")).toBeNull();
  });

  it("keeps a hidden package's detail page reachable, saying it is not for this platform", async () => {
    stubPlatformCatalog("darwin-aarch64");
    inMarketplace(<PluginDetail kind="provider" id="linuxagent" />);
    const button = await screen.findByRole("button", { name: "Not available on this platform" });
    expect(button).toBeDisabled();
  });

  it("keeps an installed package in the Library even with no build for this platform", async () => {
    stubPlatformCatalog("darwin-aarch64", [{ ...pi, id: "linuxagent", version: "1.0.0" }]);
    inMarketplace(<MarketplaceHome view="installed" kind="all" query="" onChange={vi.fn()} />);
    expect((await screen.findAllByText("Linuxagent")).length).toBeGreaterThan(0);
  });
});

const AURORA_MEMBERS = ["aurora-agent", "aurora-tab", "aurora-theme"];
const auroraIndex = signedCatalog([...index.signed.packages, auroraPlugin("1.0.0")]);

/** The Aurora plugin (agent + tab + theme) in every kind's catalog, installed as given. */
function stubPlugin(
  installed: { agent?: boolean; tab?: boolean; theme?: boolean; restart?: boolean } = {},
) {
  const agent = {
    ...pi,
    id: "aurora-agent",
    version: "1.0.0",
    restart_required: !!installed.restart,
  };
  stubBackend(installed.agent ? [agent] : []);
  const recommended = Object.fromEntries(AURORA_MEMBERS.map((id) => [id, "1.0.0"]));
  vi.mocked(catalog).mockResolvedValue({
    source_configured: true,
    cache_status: "verified",
    refreshed: true,
    used_cached_verified_catalog: false,
    recommended_versions: { pi: "2.0.0", ...recommended },
    index: auroraIndex,
  });
  vi.mocked(getManagedThemeCatalog).mockResolvedValue({
    verified: true,
    recommended_versions: { graphite: "0.2.0", ...recommended },
    index: auroraIndex,
  });
  vi.mocked(getManagedTabCatalog).mockResolvedValue({
    verified: true,
    recommended_versions: recommended,
    index: auroraIndex,
  });
  if (installed.theme)
    vi.mocked(getManagedThemes).mockResolvedValue([
      graphiteEntry("0.1.0"),
      { ...graphiteEntry("1.0.0"), id: "aurora-theme", name: "Aurora theme", active: false },
    ] as never);
  if (installed.tab) {
    vi.mocked(getManagedTabs).mockResolvedValue([
      { id: "aurora-tab", name: "Aurora tab", version: "1.0.0", error: null },
    ]);
    vi.mocked(pluginTabList).mockResolvedValue([
      tabFixture({ id: "aurora-tab", name: "Aurora tab", managed: true }),
    ]);
  }
}

function stubPluginInstalls() {
  vi.mocked(install).mockResolvedValue({ ...pi, id: "aurora-agent", version: "1.0.0" });
  vi.mocked(installManagedTab).mockResolvedValue({
    id: "aurora-tab",
    name: "Aurora tab",
    version: "1.0.0",
    error: null,
  });
  vi.mocked(installManagedTheme).mockResolvedValue({
    ...graphiteEntry("1.0.0"),
    id: "aurora-theme",
  } as never);
}

describe("multi-export plugins in the marketplace", () => {
  it("shows one plugin tile in Discover and hides its members", async () => {
    stubPlugin();
    inMarketplace(<MarketplaceHome view="discover" kind="all" query="" onChange={vi.fn()} />);
    const shelf = await screen.findByRole("region", { name: /Custom tabs/ });
    expect(within(shelf).getByRole("link", { name: /Aurora/ })).toHaveAttribute(
      "href",
      "/marketplace/$kind/$id:plugin/aurora",
    );
    // It sits on the shelf of every kind it adds, and is counted once per kind.
    expect(within(await screen.findByRole("region", { name: /Providers/ })).getByText("Aurora"));
    expect(screen.getByRole("button", { name: /Custom tabs 1/ })).toBeTruthy();
    for (const name of ["Aurora agent", "Aurora tab", "Aurora theme"])
      expect(screen.queryByText(name)).toBeNull();
  });

  it("lists what the plugin includes, each linked to its own page", async () => {
    stubPlugin({ theme: true });
    inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    const includes = await screen.findByRole("heading", { name: "Includes · 3" });
    const list = within(includes.closest("section")!);
    expect(list.getByRole("link", { name: "Aurora tab" })).toHaveAttribute(
      "href",
      "/marketplace/$kind/$id:tab/aurora-tab",
    );
    expect(list.getAllByText("Not installed")).toHaveLength(2);
    expect(screen.getByText("Partly installed")).toBeTruthy();
    expect(screen.getByText(/This plugin installs 3 components/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install 2 missing" })).toBeTruthy();
  });

  it("installs every member in catalog order, each at the plugin's version", async () => {
    stubPlugin();
    stubPluginInstalls();
    const { user } = inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.0.0" }));
    await waitFor(() =>
      expect(installManagedTheme).toHaveBeenCalledWith({
        theme_id: "aurora-theme",
        version: "1.0.0",
      }),
    );
    expect(install).toHaveBeenCalledWith({
      provider_id: "aurora-agent",
      version: "1.0.0",
    });
    expect(installManagedTab).toHaveBeenCalledWith({
      tab_id: "aurora-tab",
      version: "1.0.0",
    });
    const order = [install, installManagedTab, installManagedTheme].map(
      (fn) => vi.mocked(fn).mock.invocationCallOrder[0],
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps installing the remaining members after the marketplace is left", async () => {
    stubPlugin();
    stubPluginInstalls();
    let confirmAgent!: () => void;
    vi.mocked(install).mockReturnValue(
      new Promise((resolve) => {
        confirmAgent = () => resolve({ ...pi, id: "aurora-agent", version: "1.0.0" });
      }),
    );
    const { user, rerender } = inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.0.0" }));
    await waitFor(() => expect(install).toHaveBeenCalled());
    // Leaving /marketplace unmounts the layout route that owns the mutations.
    rerender(<p>Elsewhere</p>);
    confirmAgent();
    await waitFor(() => expect(installManagedTheme).toHaveBeenCalled());
    expect(installManagedTab).toHaveBeenCalled();
  });

  it("never offers a release a member's catalog does not list yet", async () => {
    stubPlugin();
    vi.mocked(getManagedTabCatalog).mockResolvedValue({
      verified: true,
      recommended_versions: {},
      index: signedCatalog(index.signed.packages),
    });
    inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    expect(await screen.findByRole("button", { name: "Catalog incomplete" })).toBeDisabled();
    expect(installManagedTab).not.toHaveBeenCalled();
  });

  it("stops at the first failing member and says which one", async () => {
    stubPlugin();
    stubPluginInstalls();
    vi.mocked(installManagedTab).mockRejectedValue(
      serviceError(502, "PLUGIN_TAB_DOWNLOAD", "Archive unreachable"),
    );
    const { user } = inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    await user.click(await screen.findByRole("button", { name: "Install 1.0.0" }));
    expect(
      await screen.findByText(/Stopped at Aurora tab \(custom tab\): .*Archive unreachable/),
    ).toBeTruthy();
    expect(install).toHaveBeenCalledTimes(1);
    expect(installManagedTheme).not.toHaveBeenCalled();
  });

  it("asks to enable an installed tab member and to restart for a provider", async () => {
    stubPlugin({ agent: true, tab: true, theme: true, restart: true });
    inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    expect(await screen.findByRole("button", { name: "Installed" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Enable" })).toBeTruthy();
    expect(screen.getByText(/Aurora tab is installed but off/)).toBeTruthy();
    expect(screen.getByText("Restart Cadencr to apply Aurora agent.")).toBeTruthy();
  });

  it("lists the plugin and its members in Installed, each member saying where it comes from", async () => {
    stubPlugin({ agent: true, tab: true, theme: true });
    inMarketplace(<MarketplaceHome view="installed" kind="all" query="" onChange={vi.fn()} />);
    expect(await screen.findByRole("link", { name: "Aurora" })).toBeTruthy();
    expect(screen.getByText(/3 components/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Aurora tab" })).toBeTruthy();
    expect(screen.getAllByText(/Part of Aurora/)).toHaveLength(3);
  });

  it("removes every installed member after one confirmation", async () => {
    stubPlugin({ tab: true, theme: true });
    vi.mocked(removeManagedTab).mockResolvedValue(true);
    vi.mocked(removeManagedTheme).mockResolvedValue({ success: true } as never);
    const { user } = inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    await user.click(await screen.findByRole("button", { name: "Remove Aurora…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/returns to a built-in theme/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(removeManagedTheme).toHaveBeenCalledWith("aurora-theme", {
        confirm_builtin_fallback: true,
      }),
    );
    expect(removeManagedTab).toHaveBeenCalledWith("aurora-tab");
    expect(remove).not.toHaveBeenCalled();
  });
});

/**
 * The Aurora plugin with two pages and a tab. The service allows its parts what
 * one of them was allowed, as `consent` and `enable` report. `quietAdded`: 1.0.0
 * is installed and on, and 1.1.0 adds the second page.
 */
function stubPagedPlugin(
  options: {
    quietPermissions?: string[];
    quietOff?: boolean;
    quietAdded?: boolean;
    /** The first page was declined: installed, and never turned on. */
    mainOff?: boolean;
    provider?: typeof pi;
  } = {},
) {
  if (options.provider) stubBackend([options.provider], "2.0.0");
  else stubBackend([]);
  const page = (id: string, version: string) => {
    const { package: body } = auroraTab(version);
    return { kind: "page", package: { ...body, tab: { ...body.tab, id, name: id } } };
  };
  const release = (version: string, pages: string[]) =>
    auroraPlugin(version, [...pages.map((id) => page(id, version)), auroraTab(version)]);
  const newest = options.quietAdded ? "1.1.0" : "1.0.0";
  vi.mocked(getManagedTabCatalog).mockResolvedValue({
    verified: true,
    recommended_versions: {
      "aurora-main": newest,
      "aurora-quiet": newest,
      "aurora-tab": newest,
    },
    index: signedCatalog([
      release(newest, ["aurora-main", "aurora-quiet"]),
      ...(options.quietAdded ? [release("1.0.0", ["aurora-main"])] : []),
    ]),
  });
  const asked: Record<string, string[]> = {
    "aurora-main": ["projects:read"],
    "aurora-quiet": options.quietPermissions ?? ["projects:read"],
    "aurora-tab": ["projects:read"],
  };
  const allowed = new Set<string>(options.quietAdded ? asked["aurora-main"] : []);
  const on = new Map<string, boolean>([
    ...(options.quietOff ? [["aurora-quiet", false] as const] : []),
    ...(options.quietAdded && !options.mainOff ? [["aurora-main", true] as const] : []),
  ]);
  const installed = new Map<string, string>(
    options.quietAdded
      ? [
          ["aurora-main", "1.0.0"],
          ["aurora-tab", "1.0.0"],
        ]
      : [],
  );
  const summary = (id: string) => {
    const required = !asked[id].every((scope) => allowed.has(scope));
    return tabFixture({
      id,
      name: id,
      managed: true,
      plugin_id: "aurora",
      page: id === "aurora-tab" ? undefined : { label: id },
      permissions: asked[id],
      permissions_hash: `hash-${id}`,
      enablement: {
        global: on.get(id) ?? null,
        project: null,
        effective: !!on.get(id) && !required,
        consent_required: required,
      },
    });
  };
  const entries = () =>
    [...installed].map(([id, version]) => ({ id, name: id, version, error: null }));
  vi.mocked(getManagedTabs).mockImplementation(async () => entries());
  vi.mocked(pluginTabList).mockImplementation(async () => [...installed.keys()].map(summary));
  tabMutations.read.mockImplementation(async (id: string) => summary(id));
  const put = async (id: string, version: string) => {
    installed.set(id, version);
    return { id, name: id, version, error: null };
  };
  vi.mocked(installManagedTab).mockImplementation((body) => put(body.tab_id, body.version));
  vi.mocked(updateManagedTab).mockImplementation((id, body) => put(id, body.version));
  tabMutations.consent.mockImplementation(async ({ id }: { id: string }) => {
    asked[id].forEach((scope) => allowed.add(scope));
    return summary(id);
  });
  tabMutations.enable.mockImplementation(
    async ({ id, data }: { id: string; data: { enabled: boolean } }) => {
      on.set(id, data.enabled);
      return summary(id);
    },
  );
}

describe("the permissions of a plugin with several parts", () => {
  const installPlugin = async () => {
    const view = inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    await view.user.click(await screen.findByRole("button", { name: "Install 1.0.0" }));
    return view;
  };
  const turnedOn = () => tabMutations.enable.mock.calls.map(([call]) => call.id);

  it("says once how its tabs and pages are confined and asked about", async () => {
    stubPagedPlugin();
    inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    expect(await screen.findByText(/share one set of permissions/)).toBeInTheDocument();
    expect(screen.getAllByText("Ships no native program.")).toHaveLength(3);
    expect(screen.queryByText(/runs in an isolated view/)).not.toBeInTheDocument();
  });

  it("asks once for the whole plugin, then turns every page on and no tab", async () => {
    stubPagedPlugin();
    const { user } = await installPlugin();
    await allowDialog(user, "aurora-main");
    await waitFor(() => expect(turnedOn()).toEqual(["aurora-main", "aurora-quiet"]));
    expect(tabMutations.consent).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("asks again only for the page that needs more", async () => {
    stubPagedPlugin({ quietPermissions: ["projects:read", "issues:read"] });
    const { user } = await installPlugin();
    await allowDialog(user, "aurora-main");
    const second = await screen.findByRole("dialog", { name: "Allow “aurora-quiet”?" });
    expect(within(second).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await allowDialog(user, "aurora-quiet");
    await waitFor(() => expect(turnedOn()).toEqual(["aurora-main", "aurora-quiet"]));
  });

  it("turns nothing on when the user declines", async () => {
    stubPagedPlugin();
    const { user } = await installPlugin();
    const dialog = await screen.findByRole("dialog", { name: "Allow “aurora-main”?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await act(async () => {});
    expect(tabMutations.consent).not.toHaveBeenCalled();
    expect(tabMutations.enable).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "Enable" })).toHaveLength(3);
  });

  it("asks again before the next page when the first one needs more after all", async () => {
    stubPagedPlugin();
    tabMutations.enable.mockRejectedValueOnce(
      serviceError(409, "PLUGIN_TAB_CONSENT_REQUIRED", "changed meanwhile"),
    );
    const { user } = await installPlugin();
    await allowDialog(user, "aurora-main");
    // Asked again, and the next page waits for the answer.
    await waitFor(() => expect(tabMutations.read).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("dialog", { name: "Allow “aurora-main”?" })).toBeVisible();
    expect(tabMutations.read).not.toHaveBeenCalledWith("aurora-quiet");
    expect(turnedOn()).toEqual(["aurora-main"]);
  });

  it("turns on the page an update adds, from the updates list", async () => {
    stubPagedPlugin({ quietAdded: true });
    const { user } = inMarketplace(
      <MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Update to 1.1.0" }));
    await waitFor(() => expect(turnedOn()).toEqual(["aurora-quiet"]));
    expect(tabMutations.consent).not.toHaveBeenCalled();
  });

  it("turns on the page “Update all” added before another update stopped it", async () => {
    stubPagedPlugin({ quietAdded: true, provider: { ...pi, version: "1.0.0" } });
    vi.mocked(updateManagedTheme).mockResolvedValue(graphiteEntry("0.2.0") as never);
    vi.mocked(update).mockRejectedValue(serviceError(502, "PROVIDER_DOWNLOAD", "Unreachable"));
    const { user } = inMarketplace(
      <MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Update all 3" }));
    expect(await screen.findByText(/Update all stopped: .*Unreachable/)).toBeInTheDocument();
    await waitFor(() => expect(turnedOn()).toEqual(["aurora-quiet"]));
  });

  it.each([
    { page: "turns on the page it added", mainOff: false, expected: ["aurora-quiet"] },
    { page: "leaves off a declined page it only moved", mainOff: true, expected: ["aurora-quiet"] },
  ])("$page when an update that stopped is finished", async ({ mainOff, expected }) => {
    stubPagedPlugin({ quietAdded: true, mainOff });
    const { user } = inMarketplace(<PluginDetail kind="plugin" id="aurora" />);
    const put = vi.mocked(updateManagedTab).getMockImplementation()!;
    vi.mocked(updateManagedTab).mockImplementation(async (id, body) => {
      if (id === "aurora-tab") throw serviceError(502, "PLUGIN_TAB_DOWNLOAD", "Unreachable");
      return put(id, body);
    });
    await user.click(await screen.findByRole("button", { name: "Update to 1.1.0" }));
    expect(await screen.findByText(/Stopped at .*Unreachable/)).toBeInTheDocument();
    // What is not about this listing alone names what failed.
    expect(screen.getByText(/^Custom tabs · aurora-tab: .*Unreachable$/)).toBeInTheDocument();
    expect(turnedOn()).toEqual([]);
    vi.mocked(updateManagedTab).mockImplementation(put);
    await user.click(await screen.findByRole("button", { name: "Update to 1.1.0" }));
    await waitFor(() => expect(turnedOn()).toEqual(expected));
  });

  it("asks about the page an update adds when it needs more", async () => {
    stubPagedPlugin({ quietAdded: true, quietPermissions: ["issues:read"] });
    const { user } = inMarketplace(
      <MarketplaceHome view="updates" kind="all" query="" onChange={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Update to 1.1.0" }));
    await allowDialog(user, "aurora-quiet");
    await waitFor(() => expect(turnedOn()).toEqual(["aurora-quiet"]));
  });

  it.each([
    { more: "nothing more", quietPermissions: undefined },
    { more: "more than its plugin may do", quietPermissions: ["issues:read"] },
  ])("keeps a page the user had turned off that asks for $more", async ({ quietPermissions }) => {
    stubPagedPlugin({ quietOff: true, quietPermissions });
    const { user } = await installPlugin();
    await allowDialog(user, "aurora-main");
    await waitFor(() => expect(tabMutations.read).toHaveBeenCalledWith("aurora-quiet"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(turnedOn()).toEqual(["aurora-main"]);
  });

  it("asks nothing when a part could not be installed", async () => {
    stubPagedPlugin();
    vi.mocked(installManagedTab).mockImplementation(async ({ tab_id: id }) => {
      if (id === "aurora-tab")
        throw serviceError(502, "PLUGIN_TAB_DOWNLOAD", "Archive unreachable");
      return { id, name: id, version: "1.0.0", error: null };
    });
    await installPlugin();
    expect(await screen.findByText(/Stopped at .*Archive unreachable/)).toBeInTheDocument();
    expect(tabMutations.read).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("language server marketplace", () => {
  const lspPackage = {
    kind: "lsp",
    package: {
      lsp: {
        id: "custom-server",
        name: "Custom server",
        description: "Custom language tools",
        version: "1.0.0",
        repository: "https://github.com/acme/custom",
        license: "MIT",
        protocol_version: 1,
        languages: [{ id: "custom", extensions: ["custom"], filenames: [] }],
        root_markers: [],
        role: "general",
        args: [],
        initialization_options: {},
        distribution: { binary: {} },
      },
      host: { publisher: "acme", compatibility: { min_app_version: "0.15.0" } },
    },
  };
  const server = {
    lsp_id: "custom-server",
    name: "Custom server",
    description: "Custom language tools",
    version: "1.0.0",
    language_ids: ["custom"],
    languages: [],
    role: "general",
    status: "legacy",
  };
  function stubLsp(reason?: string, minimum?: string) {
    let managed = false;
    vi.mocked(customInstance).mockImplementation(async (request) => {
      if (request.url === "/api/lsp/catalog")
        return {
          index: signedCatalog([
            minimum
              ? {
                  ...lspPackage,
                  package: {
                    ...lspPackage.package,
                    lsp: {
                      ...lspPackage.package.lsp,
                      distribution: {
                        binary: {
                          "darwin-aarch64": {
                            archive:
                              "https://github.com/acme/custom/releases/download/v1/server.tgz",
                            sha256: "a".repeat(64),
                            size: 200,
                            entry: "server",
                            entry_sha256: "b".repeat(64),
                            entry_size: 100,
                            runtime: "native",
                            macos_min_version: minimum,
                          },
                        },
                      },
                    },
                  },
                }
              : lspPackage,
          ]),
          host_platform: "darwin-aarch64",
          verified: true,
          recommended_versions: reason ? {} : { "custom-server": "1.0.0" },
          unavailable_versions: reason ? { "custom-server": { "1.0.0": reason } } : {},
        } as never;
      if (request.url === "/api/lsp/install") managed = true;
      if (request.url === "/api/lsp/servers" || request.url === "/api/lsp/install")
        return { servers: [{ ...server, status: managed ? "managed" : "legacy" }] } as never;
      throw new Error(`Unexpected LSP request ${request.url}`);
    });
  }

  it("offers a managed install over an external server at the same version without a provider toggle", async () => {
    stubLsp();
    const { user } = inMarketplace(<PluginDetail kind="lsp" id="custom-server" />);
    const button = await screen.findByRole("button", { name: "Install managed version 1.0.0" });
    expect(screen.queryByRole("button", { name: "Enable" })).not.toBeInTheDocument();
    expect(
      vi.mocked(customInstance).mock.calls.some(([request]) => request.url === "/api/lsp/install"),
    ).toBe(false);
    await user.click(button);
    await waitFor(() =>
      expect(customInstance).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "/api/lsp/install",
          data: { lsp_id: "custom-server", version: "1.0.0" },
        }),
      ),
    );
    expect(await screen.findByRole("button", { name: "Installed" })).toBeDisabled();
  });

  it("keeps removal available when managed metadata is invalid and no catalog is available", async () => {
    let removed = false;
    vi.mocked(customInstance).mockImplementation(async (request) => {
      if (request.url === "/api/lsp/catalog")
        return { index: null, verified: false, recommended_versions: {} } as never;
      if (request.url === "/api/lsp/remove") removed = true;
      return {
        servers: removed
          ? []
          : [{ ...server, status: "invalid", version: null, error: "Revocation policy expired" }],
      } as never;
    });
    const { user } = inMarketplace(<PluginDetail kind="lsp" id="custom-server" />);
    const remove = await screen.findByRole("button", { name: "Remove Custom server…" });
    expect(screen.getAllByText(/Revocation policy expired/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Installed outside the marketplace")).not.toBeInTheDocument();
    await user.click(remove);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(customInstance).toHaveBeenCalledWith(
        expect.objectContaining({ url: "/api/lsp/remove", data: { lsp_id: "custom-server" } }),
      ),
    );
  });

  it.each([
    ["node", "Needs Node.js on this machine"],
    ["protocol", "Needs a newer Cadencr"],
    ["policy", "Installation policy unavailable"],
    ["operating_system", "Requires macOS 15.0.0 or newer"],
  ])("explains %s availability without offering install", async (reason, label) => {
    stubLsp(reason, reason === "operating_system" ? "15.0.0" : undefined);
    inMarketplace(<PluginDetail kind="lsp" id="custom-server" />);
    expect(await screen.findByRole("button", { name: label })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Install managed/ })).not.toBeInTheDocument();
  });
});
