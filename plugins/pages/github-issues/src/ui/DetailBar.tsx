import type { ReactElement, ReactNode } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import { Button } from "@cadencr/tab-kit";

import { usePageShortcut } from "@/lib/shortcuts";
import { useOpenLink } from "@/lib/useAct";
import { RefreshAll } from "./RefreshButton";

/** Moves to the one before or after in the list it was opened from. */
export interface Neighbors {
  onBack: () => void;
  onPrevious: (() => void) | null;
  onNext: (() => void) | null;
}

/** The same ways out, from the keyboard. */
export const keysOf = ({
  onBack,
  onPrevious,
  onNext,
}: Neighbors): Record<string, () => void | false> => ({
  Escape: onBack,
  j: onNext ?? noKey,
  k: onPrevious ?? noKey,
});
const noKey = (): false => false;

/** The top of an opened issue or pull request: where it is, and the ways out. */
export function DetailBar({
  neighbors: { onBack, onPrevious, onNext },
  place,
  title,
  url,
  keys = true,
  children,
}: {
  neighbors: Neighbors;
  place: string;
  /** Only when it is not already on screen in full. */
  title?: string;
  url: string;
  /** Those keys lead there now: they are said. */
  keys?: boolean;
  children?: ReactNode;
}): ReactElement {
  const open = useOpenLink();
  const outKeys = usePageShortcut("open-in-github", () => open(url));
  return (
    <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border pr-4 pl-2">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Back to the list"
        title={keys ? "Back to the list (Esc)" : "Back to the list"}
        onClick={onBack}
      >
        <ArrowLeft aria-hidden />
      </Button>
      <p className="flex min-w-0 flex-1 items-baseline gap-2 text-[13px]">
        <span className="shrink-0 text-muted-foreground">{place}</span>
        {title && <span className="hidden truncate font-medium @3xl:inline">{title}</span>}
      </p>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Previous in the list"
        title={keys ? "Previous in the list (K)" : "Previous in the list"}
        disabled={!onPrevious}
        onClick={onPrevious ?? undefined}
      >
        <ChevronUp aria-hidden />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Next in the list"
        title={keys ? "Next in the list (J)" : "Next in the list"}
        disabled={!onNext}
        onClick={onNext ?? undefined}
      >
        <ChevronDown aria-hidden />
      </Button>
      <RefreshAll />
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Open in GitHub"
        title={`Open in GitHub${outKeys}`}
        className="mr-1.5"
        onClick={() => open(url)}
      >
        <ExternalLink aria-hidden />
      </Button>
      {children}
    </header>
  );
}
