import { memo, type ReactElement, type ReactNode } from "react";
import type { McpIcon } from "@/api/generated";
import { useMcpIconImage, useMcpServerIcons } from "@/hooks/useMcpIcon";
import { useTheme } from "@/hooks/useTheme";
import { pickMcpIcon } from "@/lib/mcp-icon";
import { useMcpServerScope } from "@/lib/mcp-server-scope";
import { cn } from "@/lib/utils";

interface McpIconImageProps {
  /** The icons the server's registry entry declares, sharpest first. */
  icons: readonly McpIcon[];
  className?: string;
  /** Drawn while the icon loads, and when it cannot. */
  fallback?: ReactNode;
}

/** A registry icon, never an error: whatever goes wrong leaves `fallback`. */
export function McpIconImage(props: McpIconImageProps): ReactElement {
  // Few icons depend on the theme, and a transcript can draw hundreds of them.
  return props.icons.some((icon) => icon.theme) ? (
    <ThemedMcpIcon {...props} />
  ) : (
    <LoadedMcpIcon {...props} icon={props.icons[0]} />
  );
}

function ThemedMcpIcon(props: McpIconImageProps): ReactElement {
  const { appearance } = useTheme().theme;
  return <LoadedMcpIcon {...props} icon={pickMcpIcon(props.icons, appearance)} />;
}

function LoadedMcpIcon({
  icon,
  className,
  fallback = null,
}: Omit<McpIconImageProps, "icons"> & { icon: McpIcon | undefined }): ReactElement {
  const url = useMcpIconImage(icon?.src);
  if (!url) return <>{fallback}</>;
  return <img src={url} alt="" aria-hidden draggable={false} className={className} />;
}

/**
 * The icon of the MCP server behind a call, when the registry entry it runs
 * declares one; `fallback` otherwise. The server is looked up among those of the
 * conversation around it (`McpServerScope`): its provider's CLI, in its project,
 * on its machine.
 */
export const McpServerIcon = memo(function McpServerIcon({
  server,
  className,
  fallback = null,
}: {
  /** The name the CLI registers the server under; none for Cadencr's own. */
  server: string | undefined;
  className?: string;
  fallback?: ReactNode;
}): ReactElement {
  const icons = useMcpServerIcons(useMcpServerScope(), server);
  if (!icons?.length) return <>{fallback}</>;
  return (
    <McpIconImage
      icons={icons}
      fallback={fallback}
      className={cn("shrink-0 rounded-[3px] object-contain", className)}
    />
  );
});
