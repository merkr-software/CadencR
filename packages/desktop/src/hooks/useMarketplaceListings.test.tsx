import { beforeEach, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "@/test-utils";
import { lspInventoryQuery } from "./useLspMarketplace";
import { useMarketplaceUpdateCount } from "./useMarketplaceListings";

const mocks = vi.hoisted(() => ({ inventoryReads: 0, status: "managed" }));

const server = {
  id: "custom-server",
  name: "Custom server",
  description: "",
  version: "1.1.0",
  repository: "https://github.com/acme/custom",
  license: "MIT",
  protocol_version: 1,
  languages: [{ id: "custom", extensions: ["custom"], filenames: [] }],
  root_markers: [],
  role: "general",
  args: [],
  initialization_options: {},
  distribution: {
    binary: {
      "darwin-aarch64": {
        archive: "https://github.com/acme/custom/releases/download/v1/server.tgz",
        sha256: "a".repeat(64),
        size: 200,
        entry: "server",
        entry_sha256: "b".repeat(64),
        entry_size: 100,
        runtime: "native",
      },
    },
  },
};

// Every other catalog and inventory is empty: only language servers count here.
vi.mock("./useMarketplace", () => ({
  providerCatalogQuery: { queryKey: ["p-catalog"], queryFn: () => null },
  providerInventoryQuery: { queryKey: ["p-inventory"], queryFn: () => null },
}));
vi.mock("./useTabMarketplace", () => ({
  tabCatalogQuery: { queryKey: ["t-catalog"], queryFn: () => null },
  tabInventoryQuery: { queryKey: ["t-inventory"], queryFn: () => null },
}));
vi.mock("./useThemeMarketplace", () => ({
  themeCatalogQuery: { queryKey: ["th-catalog"], queryFn: () => null },
}));
vi.mock("./useManagedThemes", () => ({ useManagedThemes: () => ({ data: undefined }) }));
vi.mock("@/api/client", async (original) => ({
  ...(await original<object>()),
  customInstance: async ({ url }: { url: string }) => {
    if (url === "/api/lsp/servers") {
      mocks.inventoryReads += 1;
      return {
        servers: [
          {
            lsp_id: "custom-server",
            name: "Custom server",
            description: "",
            language_ids: ["custom"],
            languages: [],
            role: "general",
            status: mocks.status,
            version: "1.0.0",
          },
        ],
      };
    }
    const { signedCatalog } = await import("@/lib/marketplace-plugin-fixtures");
    return {
      verified: true,
      index: signedCatalog([
        {
          kind: "lsp",
          package: {
            lsp: server,
            host: { publisher: "acme", compatibility: { min_app_version: "0.15.0" } },
          },
        },
      ]),
      recommended_versions: { "custom-server": "1.1.0" },
    };
  },
}));

// For the whole file: the hook cancels its callback on unmount, after each test.
vi.stubGlobal("requestIdleCallback", (run: () => void) => setTimeout(run, 0));
vi.stubGlobal("cancelIdleCallback", clearTimeout);

function setup() {
  const client = createTestQueryClient();
  const hook = renderHook(() => useMarketplaceUpdateCount(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { client, ...hook };
}

beforeEach(() => {
  mocks.inventoryReads = 0;
  mocks.status = "managed";
});

it("counts a language server update, listing the servers once however often settings change", async () => {
  const { client, result } = setup();
  await waitFor(() => expect(result.current).toBe(1));
  expect(mocks.inventoryReads).toBe(1);
  await act(() => client.invalidateQueries({ queryKey: lspInventoryQuery.queryKey }));
  expect(mocks.inventoryReads).toBe(1);

  // An install elsewhere still reaches the count, through the shared entry.
  act(() => client.setQueryData(lspInventoryQuery.queryKey, { servers: [] }));
  await waitFor(() => expect(result.current).toBe(0));
});

it("leaves out a server installed outside the marketplace", async () => {
  mocks.status = "legacy";
  const { client, result } = setup();
  await waitFor(() => expect(mocks.inventoryReads).toBe(1));
  await waitFor(() => expect(client.getQueryData(["marketplace", "lsp-catalog"])).toBeDefined());
  expect(result.current).toBe(0);
});
