import { useId, type ReactElement, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { cn } from "@/lib/utils";
import { HOME_ROW_CLASS } from "./home-row";

/**
 * A row that unfolds its details in place, under a line that always sums it
 * up. Its chevron sits left of the rail, where it moves nothing: under the
 * pointer, on focus, once open, and always on a touch screen. In a row without
 * a glyph it takes that place on the rail, and stays in sight.
 */
export function HomeDisclosure({
  open,
  onToggle,
  summary,
  glyphless = false,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  summary: ReactNode;
  /** The summary is words only. */
  glyphless?: boolean;
  children: ReactNode;
}): ReactElement {
  const regionId = useId();
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={onToggle}
        className={cn(HOME_ROW_CLASS, "group/disclosure relative")}
      >
        <span
          aria-hidden
          className={cn(
            "grid shrink-0 place-items-center text-muted-foreground",
            glyphless
              ? "size-4"
              : [
                  "absolute inset-y-0 left-0 w-3 transition-opacity duration-150",
                  "group-hover/disclosure:opacity-100 group-focus-visible/disclosure:opacity-100",
                  !open && "can-hover:opacity-0",
                ],
          )}
        >
          <ChevronRightIcon
            className={cn("size-3 transition-[rotate] duration-150", open && "rotate-90")}
          />
        </span>
        {summary}
      </button>
      {/* As wide as a row: folding clips what it holds, washes included. */}
      <div id={regionId} className="-mr-2 -ml-3">
        <CollapsibleSection open={open}>
          <div className="pr-2 pl-3">{children}</div>
        </CollapsibleSection>
      </div>
    </>
  );
}
