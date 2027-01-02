import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement } from "react";
import { FileCodeIcon, Loader2Icon } from "lucide-react";

import { ResolvedShortcutHint } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import { useScopedGlobalShortcutById } from "@/hooks/useShortcut";
import {
  formatSourceLocation,
  primarySource,
  secondarySource,
  sourceFileName,
  type BrowserElementSource,
  type BrowserSourceLocation,
} from "@/shared/browser-source";

interface BrowserCommentSourceProps {
  source: BrowserElementSource | undefined;
  pending: boolean | undefined;
  onOpen: (location: BrowserSourceLocation) => void;
}

/**
 * Where the picked element comes from, above the comment field. Nothing at all
 * when it is not known: most pages have no source, and that is not a problem.
 */
function BrowserCommentSourceImpl(props: BrowserCommentSourceProps): ReactElement | null {
  const { t } = useUiTranslation();
  const { source, pending, onOpen } = props;
  const primary = source && primarySource(source);
  useScopedGlobalShortcutById(
    "browser-open-source",
    (event) => {
      if (!primary) return;
      event.preventDefault();
      onOpen(primary);
    },
    "browser",
    { enabled: primary !== undefined },
  );
  if (pending) {
    return (
      <p
        role="status"
        className="flex h-7 items-center gap-1.5 px-3 pt-1 text-xs text-muted-foreground"
      >
        <Loader2Icon className="size-3.5 animate-spin" />
        {t("workspace.tools.browserCommentSource.looking", "Looking for its file…")}
      </p>
    );
  }
  if (!source || !primary) return null;
  const other = secondarySource(source);
  return (
    <div className="flex flex-col px-3 pt-1.5">
      <div className="flex items-center gap-1.5">
        <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <SourcePath location={primary} />
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto shrink-0"
          onClick={() => onOpen(primary)}
        >
          {t("workspace.tools.browserCommentSource.open", "Open")}
          <ResolvedShortcutHint shortcutId="browser-open-source" />
        </Button>
      </div>
      {other ? (
        <button
          type="button"
          title={formatSourceLocation(other)}
          className="ml-5 max-w-full self-start truncate rounded-sm text-left text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:outline-none"
          onClick={() => onOpen(other)}
        >
          <OtherPlace source={source} location={other} />
        </button>
      ) : null}
    </div>
  );
}

/** The end of the path is what tells files apart: the folders give way first. */
function SourcePath({ location }: { location: BrowserSourceLocation }): ReactElement {
  const name = sourceFileName(location);
  const folder = location.path.slice(0, -name.length);
  return (
    <span
      title={formatSourceLocation(location)}
      className="flex min-w-0 font-mono text-xs text-foreground"
    >
      <span className="min-w-0 truncate text-muted-foreground">{folder}</span>
      <span className="shrink-0">{formatSourceLocation({ ...location, path: name })}</span>
    </span>
  );
}

function OtherPlace({
  source,
  location,
}: {
  source: BrowserElementSource;
  location: BrowserSourceLocation;
}): string {
  const { t } = useUiTranslation();
  const place = formatSourceLocation({ ...location, path: sourceFileName(location) });
  return source.primary === "usage"
    ? t("workspace.tools.browserCommentSource.definedIn", "Defined in {{place}}", { place })
    : t("workspace.tools.browserCommentSource.usedIn", "Component used in {{place}}", { place });
}

export const BrowserCommentSource = memo(BrowserCommentSourceImpl);
