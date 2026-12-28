import { useMemo, type ReactElement, type ReactNode } from "react";
import { Popper } from "radix-ui/internal";
import { cn } from "@/lib/utils";

const RING_PADDING = 1;
const CORNER_GAP = 16;
/** The height a card takes, with its longest text. */
const ROOM_FOR_CARD = 370;

/** Where a card with nothing to point at goes: the bottom right corner. */
const CORNER_ANCHOR = {
  getBoundingClientRect: (): DOMRect =>
    new DOMRect(window.innerWidth - CORNER_GAP, window.innerHeight - CORNER_GAP, 0, 0),
};

/**
 * What the card keeps clear of: its element, or for one in the composer the
 * whole of it, so that the card never lies over what the user is writing. With
 * room for it, that includes what is stacked on the composer, such as the
 * settings of the skill being written.
 */
function placeBeside(anchor: HTMLElement) {
  const composer = anchor.closest<HTMLElement>("[data-composer-card]");
  if (!composer) return anchor;
  const bar = composer.closest<HTMLElement>("[data-agent-prompt-bar]") ?? composer;
  return {
    contextElement: bar,
    getBoundingClientRect: (): DOMRect => {
      const { left, width } = anchor.getBoundingClientRect();
      const { top: composerTop, bottom } = composer.getBoundingClientRect();
      const { top: barTop } = bar.getBoundingClientRect();
      const top = barTop >= ROOM_FOR_CARD ? barTop : composerTop;
      return new DOMRect(left, top, width, bottom - top);
    },
  };
}

interface GuideFrameProps {
  /** Null: the card stands alone in the corner. */
  anchor: HTMLElement | null;
  isHidden: boolean;
  children: ReactNode;
}

/**
 * Places the card beside its anchor. Radix's bare Popper on purpose: a Popover
 * also listens for Escape on the document and would swallow the app's.
 */
export function GuideFrame({ anchor, isHidden, children }: GuideFrameProps): ReactElement {
  const virtualRef = useMemo(
    () => ({ current: anchor ? placeBeside(anchor) : CORNER_ANCHOR }),
    [anchor],
  );
  return (
    <Popper.Root>
      <Popper.Anchor virtualRef={virtualRef} />
      <Popper.Content
        side="top"
        align={anchor ? "start" : "end"}
        sideOffset={anchor ? 4 : 0}
        collisionPadding={12}
        // Under dialogs and menus, and clickable over the window's drag region.
        // Not `invisible`: it would drop the focus for the moment a step is looked for.
        className={cn("titlebar-no-drag z-[49]", isHidden && "pointer-events-none opacity-0")}
      >
        {children}
        {anchor && (
          <Popper.Arrow asChild width={14} height={7}>
            <svg width={14} height={7} viewBox="0 0 14 7" aria-hidden className="-mt-px">
              <path d="M0 0 L7 7 L14 0" className="fill-popover stroke-border" />
            </svg>
          </Popper.Arrow>
        )}
      </Popper.Content>
    </Popper.Root>
  );
}

/** The outline of the anchored element, drawn over it: the element is left alone. */
export function GuideRing({ rect }: { rect: DOMRect }): ReactElement {
  return (
    <div
      aria-hidden
      data-guide-ring
      className="pointer-events-none fixed z-[49] rounded-lg ring-2 ring-primary"
      style={{
        top: rect.top - RING_PADDING,
        left: rect.left - RING_PADDING,
        width: rect.width + RING_PADDING * 2,
        height: rect.height + RING_PADDING * 2,
      }}
    />
  );
}
