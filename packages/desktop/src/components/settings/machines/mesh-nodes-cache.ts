import type { QueryClient } from "@tanstack/react-query";
import { getListMeshNodesQueryKey, type MeshNode } from "@/api/generated";

/**
 * Put the list a mutation answered in the cache. A poll started before the
 * mutation is cancelled first, or its older answer would land after and
 * bring the previous list back.
 */
export async function replaceMeshNodes(queryClient: QueryClient, nodes: MeshNode[]): Promise<void> {
  const queryKey = getListMeshNodesQueryKey();
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData(queryKey, nodes);
}
