import { useEffect, useMemo, useState } from "react";
import { useProjectColor } from "@/hooks/useProjectColor";
import { useProjectIconUrl } from "@/hooks/useProjectIcon";
import type { PromptReferenceProject } from "./prompt-reference-look";

/** A project's glyph: its logo, or its color when it has none that decodes. */
export function usePromptReferenceProject(projectId: number): PromptReferenceProject {
  const color = useProjectColor(projectId);
  const iconUrl = useDecodableImageUrl(useProjectIconUrl(projectId));
  return useMemo(() => ({ color, iconUrl }), [color, iconUrl]);
}

/**
 * `url`, unless the browser failed to decode it. A CSS background has no error
 * event, so this probes the image once and falls back to `null` on failure, as
 * `ProjectBadge`'s `onError` does, without delaying the logo.
 */
function useDecodableImageUrl(url: string | null): string | null {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    const image = new Image();
    image.onerror = () => setFailedUrl(url);
    image.src = url;
    return () => {
      image.onerror = null;
    };
  }, [url]);
  return url !== failedUrl ? url : null;
}
