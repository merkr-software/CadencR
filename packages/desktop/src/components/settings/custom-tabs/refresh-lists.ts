import type { QueryClient } from "@tanstack/react-query";
import { invalidateByExactUrl, invalidateByUrlPrefix } from "@/lib/queryClient";

/**
 * Creating or setting up a tab or a plugin adds a project and a conversation,
 * and the parts of a plugin are listed on their own too, its theme included.
 */
export async function refreshCustomTabLists(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    invalidateByExactUrl(queryClient, ["/api/projects", "/api/features", "/api/themes"]),
    invalidateByUrlPrefix(queryClient, ["/api/plugin-tabs", "/api/plugin-bundles"]),
  ]);
}
