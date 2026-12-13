import type { QueryClient } from "@tanstack/react-query";
import { lspCatalogQuery, lspInventoryQuery } from "@/hooks/useLspMarketplace";
import type { LspCatalog, LspInventory } from "@/lib/lsp/marketplace";
import { seedQuery } from "./render-with-queries";

export function emptyLspCatalog(client: QueryClient) {
  seedQuery<LspInventory>(client, lspInventoryQuery.queryKey, { servers: [] });
  seedQuery<LspCatalog>(client, lspCatalogQuery.queryKey, {
    index: null,
    verified: false,
    recommended_versions: {},
  });
}
