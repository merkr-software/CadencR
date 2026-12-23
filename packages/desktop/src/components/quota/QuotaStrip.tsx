import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { useScrollEdges, type ScrollEdges } from "@/hooks/useScrollEdges";
import { cn } from "@/lib/utils";

/** Share of the visible width one arrow moves by: the last mark stays in view. */
const STEP = 0.75;

/**
 * One centered line of marks. Once they no longer fit, the line scrolls
 * sideways, with an arrow on each side that hides some.
 */
export function QuotaStrip({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  const { ref, element, edges } = useScrollEdges();
  const step = (direction: 1 | -1) =>
    element?.scrollBy({ left: direction * element.clientWidth * STEP });
  return (
    <div data-sidebar-quotas className="relative mx-1 mb-2 shrink-0 has-[ul:empty]:hidden">
      <div
        ref={ref}
        // The scroll padding keeps a mark focused with Tab clear of the arrows.
        className="scroll-px-8 overflow-x-auto overflow-y-hidden scroll-smooth [scrollbar-width:none]"
        style={edgeFade(edges)}
      >
        {/* Auto margins center the line, and give way once it overflows. */}
        <ul aria-label={label} className="mx-auto flex w-max items-center">
          {children}
        </ul>
      </div>
      <StripArrow icon={ChevronLeft} side="left" shown={edges.start} onStep={() => step(-1)} />
      <StripArrow icon={ChevronRight} side="right" shown={edges.end} onStep={() => step(1)} />
    </div>
  );
}

/**
 * For the mouse only: Tab already goes through the marks and reveals them. The
 * last click hides the arrow, which still covers the mark under it until the
 * pointer leaves: that mark would open its panel otherwise.
 */
function StripArrow({
  icon: Icon,
  side,
  shown,
  onStep,
}: {
  icon: LucideIcon;
  side: "left" | "right";
  shown: boolean;
  onStep: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      aria-hidden
      tabIndex={-1}
      data-quota-scroll={side}
      data-shown={shown}
      // Leaves the focus where the user is typing.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onStep}
      className={cn(
        "absolute inset-y-0 flex w-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground",
        side === "left" ? "left-0" : "right-0",
        !shown && "pointer-events-none opacity-0 pointer-fine:hover:pointer-events-auto",
      )}
    >
      <Icon className="size-3.5" />
    </button>
  );
}

/** Fades the marks out before an arrow. A mask, since the sidebar can be translucent. */
function edgeFade({ start, end }: ScrollEdges): CSSProperties | undefined {
  if (!start && !end) return undefined;
  const from = start ? "transparent 1.25rem, black 2rem" : "black 0";
  const to = end ? "black calc(100% - 2rem), transparent calc(100% - 1.25rem)" : "black 100%";
  return { maskImage: `linear-gradient(to right, ${from}, ${to})` };
}
