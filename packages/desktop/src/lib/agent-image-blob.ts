import { customInstance } from "@/api/client";

/**
 * Fetch an image an agent posted in chat by local path. The service serves it
 * only when the feature's transcript shows `src` as an image; callers turn the
 * Blob into a `blob:` object URL, the one image source the renderer CSP admits
 * over remote access as well as locally.
 *
 * `src` is passed exactly as the markdown renderer received it: the service
 * resolves relative paths against the feature's working directory.
 */
function agentImageBlob(featureId: number, src: string, signal?: AbortSignal): Promise<Blob> {
  return customInstance<Blob>({
    url: `/api/features/${featureId}/agent-image`,
    method: "GET",
    params: { src },
    responseType: "blob",
    signal,
  });
}

/** An agent image's query, so one screenshot shown twice, or in the viewer, is fetched once. */
export function agentImageBlobQuery(featureId: number, src: string) {
  return {
    queryKey: [`/api/features/${featureId}/agent-image`, { src }] as const,
    queryFn: ({ signal }: { signal?: AbortSignal }) => agentImageBlob(featureId, src, signal),
    // Keeps scroll-back in the virtualized stream cheap without pinning every
    // screenshot of a long QA run (up to 25 MB each) for minutes.
    staleTime: 5 * 60_000,
    gcTime: 60_000,
  };
}
