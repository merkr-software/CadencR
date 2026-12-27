import { useEffect, useState, type ReactElement } from "react";
import { pluginPageAvatar, type PluginIssueUser } from "@cadencr/tab-sdk/api";
import { cn } from "@cadencr/tab-kit";

/** Pictures read so far, by address. A failed one may be asked for again later. */
const pictures = new Map<string, Promise<string>>();

function picture(url: string): Promise<string> {
  const known = pictures.get(url);
  if (known) return known;
  const read = pluginPageAvatar({ url }).then((blob) => URL.createObjectURL(blob));
  pictures.set(url, read);
  read.catch(() => pictures.delete(url));
  return read;
}

const SIZES = { sm: "size-5 text-[9px]", md: "size-6 text-[10px]", lg: "size-8 text-xs" } as const;

/** Someone's picture; their initials until it is there, or when it cannot be. */
export function Avatar({
  user,
  size = "md",
  className,
}: {
  user: PluginIssueUser | null | undefined;
  size?: keyof typeof SIZES;
  className?: string;
}): ReactElement {
  const url = user?.avatar_url ?? null;
  const [shown, setShown] = useState<{ url: string; src: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let current = true;
    // The initials say who it is just as well: a missing picture is no failure to report.
    picture(url).then(
      (src) => current && setShown({ url, src }),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [url]);
  const name = user?.login ?? "Someone";
  const shape = cn("shrink-0 rounded-full", SIZES[size], className);
  if (shown && shown.url === url)
    return <img src={shown.src} alt="" title={name} className={cn(shape, "object-cover")} />;
  return (
    <span
      aria-hidden
      title={name}
      className={cn(
        shape,
        "inline-flex items-center justify-center bg-accent font-medium text-muted-foreground uppercase select-none",
      )}
    >
      {name.slice(0, 2)}
    </span>
  );
}
