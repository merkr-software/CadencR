import { useId, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** Which cards the user opened; owned by the page, since its lists are virtualized. */
export interface Disclosure {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}

const HEADER_CLASS = "flex w-full items-start gap-3 text-left";
const TOGGLE_CLASS =
  "transition-colors duration-100 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** A header that opens what is under it. */
export function DisclosureHeader({
  disclosure: { expanded, onExpandedChange },
  controls,
  trailing,
  className,
  children,
}: {
  disclosure: Disclosure;
  controls: string;
  trailing?: ReactNode;
  className: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={() => onExpandedChange(!expanded)}
      className={cn(HEADER_CLASS, TOGGLE_CLASS, className)}
    >
      {children}
      <span className="flex shrink-0 items-center gap-2 self-center">
        {trailing}
        <ChevronRight
          aria-hidden
          className={cn(
            "size-4 text-muted-foreground transition-transform duration-150",
            expanded && "rotate-90",
          )}
        />
      </span>
    </button>
  );
}

/** What names a plugin at a glance, whatever it adds. */
export interface PluginIdentity {
  icon: ReactNode;
  name: string;
  version?: string | null;
  badges?: ReactNode;
  /** What it adds, then what it is for. */
  summary: string;
  /** Lines under the summary: what the user should know or do. */
  notes?: ReactNode;
}

function Identity({ icon, name, version, badges, summary, notes }: PluginIdentity) {
  return (
    <>
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate text-sm font-medium">{name}</span>
          {version ? (
            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
              v{version}
            </span>
          ) : null}
          {badges}
        </span>
        <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground sm:line-clamp-1">
          {summary}
        </span>
        {notes}
      </span>
    </>
  );
}

const CARD_CLASS = "overflow-hidden rounded-lg border border-border bg-card";

/** One plugin: what it is at a glance, the rest one click away. */
export function PluginCard({
  disclosure,
  trailing,
  children,
  ...identity
}: PluginIdentity & {
  disclosure: Disclosure;
  trailing?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const bodyId = useId();
  return (
    <div className={CARD_CLASS}>
      <DisclosureHeader
        disclosure={disclosure}
        controls={bodyId}
        trailing={trailing}
        className="px-4 py-3"
      >
        <Identity {...identity} />
      </DisclosureHeader>
      {disclosure.expanded ? (
        <div id={bodyId} className="border-t border-border/60">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** A plugin with nothing to set here: only its name, and the way to where it is set. */
export function PlainPluginCard({
  action,
  ...identity
}: PluginIdentity & { action: ReactNode }): React.JSX.Element {
  return (
    <div className={cn(CARD_CLASS, "flex items-start gap-3 px-4 py-3")}>
      <Identity {...identity} />
      <span className="shrink-0 self-center">{action}</span>
    </div>
  );
}
