import { customInstance } from "@/api/client";
import type { McpIcon } from "@/api/generated";
import { readBlobDataUrl } from "@/lib/prompt-image-cache";
import { requestSlots } from "@/lib/request-slots";
import type { ThemeAppearance } from "@/lib/themes/types";

/**
 * The icon to draw on a `appearance` theme, from an entry's icons (sharpest
 * first): one drawn for it, else one for any background, else what there is.
 */
export function pickMcpIcon(
  icons: readonly McpIcon[],
  appearance: ThemeAppearance,
): McpIcon | undefined {
  return (
    icons.find((icon) => icon.theme === appearance) ?? icons.find((icon) => !icon.theme) ?? icons[0]
  );
}

/** A page of the registry holds dozens of icons, each a download the first time. */
const withIconSlot = requestSlots(2);

/**
 * A registry icon's bytes, as a `data:` URL. The service fetches them: the
 * renderer CSP (`img-src 'self' data: blob:`) blocks the publisher's host. One
 * string every row of a transcript shares, with no object URL to revoke.
 */
export async function mcpIconDataUrl(src: string, signal?: AbortSignal): Promise<string> {
  const blob = await withIconSlot(signal, () =>
    customInstance<Blob>({
      url: "/api/agent-extensions/mcp/icon",
      method: "GET",
      params: { url: src },
      responseType: "blob",
      signal,
    }),
  );
  return readBlobDataUrl(blob);
}

export function mcpIconQueryKey(src: string): readonly unknown[] {
  return ["/api/agent-extensions/mcp/icon", { url: src }];
}
