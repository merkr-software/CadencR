import { createFileRoute } from "@tanstack/react-router";

/**
 * A conversation that runs on another machine of the mesh, by machine and
 * conversation uuid (ids collide across machines). The page is in the lazy half.
 */
export const Route = createFileRoute("/machines/$machineId/conversations/$conversationUuid")({});
