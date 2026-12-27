import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type RefCallback,
} from "react";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { jumpToRow } from "./message-navigator-scroll";
import type { SubagentCards } from "./subagent-cards";

/**
 * What links a session's transcript and its composer's agent list, provided
 * by `AgentSession`: the cards' bridge, and the transcript's scroll owner for
 * its revealer. Absent outside a session: the list then shows
 * every running agent and a reveal reports false.
 */
export interface SubagentLink {
  cards: SubagentCards;
  transcript: TranscriptScroll;
}

export const SubagentLinkContext = createContext<SubagentLink | null>(null);

function holdsCarrier(block: AgentBlockData, toolUseId: string): boolean {
  if (block.toolUseId === toolUseId) return true;
  return block.childBlocks?.some((child) => holdsCarrier(child, toolUseId)) ?? false;
}

/**
 * Key of the row holding a sub-agent's card: its own for a top-level carrier, its root
 * ancestor's for a nested one (nested cards render inside their parent's).
 * Carriers never fold into a compact flow, so only block rows are searched.
 */
export function findSubagentRow(items: readonly DisplayItem[], toolUseId: string): string | null {
  const row = items.find((item) => item.kind === "block" && holdsCarrier(item.block, toolUseId));
  return row?.key ?? null;
}

/**
 * Lends the transcript to the cards' bridge while mounted: its scroller (what
 * "on screen" means) and its revealer, which scrolls the row holding a card
 * to the top and flashes the card itself (its root card when it is nested in
 * a closed parent).
 */
export function useSubagentCardsStream(items: readonly DisplayItem[]): void {
  const link = useContext(SubagentLinkContext);
  // Read at click time: `items` changes on every streaming delta.
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    if (!link) return;
    const { cards, transcript } = link;
    return cards.attach({
      getScroller: () => transcript.scroller,
      reveal: (toolUseId) => {
        const rowKey = findSubagentRow(itemsRef.current, toolUseId);
        if (rowKey === null) return false;
        return jumpToRow({
          transcript,
          rowKey,
          flashSelectors: [
            `[data-subagent-id="${CSS.escape(toolUseId)}"]`,
            '[data-tool-family="task"]',
          ],
        });
      },
    });
  }, [link]);
}

/** Ref for a sub-agent's card: reports it to the bridge while mounted. */
export function useSubagentCardRef(toolUseId: string | undefined): RefCallback<HTMLElement> {
  const cards = useContext(SubagentLinkContext)?.cards;
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element || !cards || !toolUseId) return;
      return cards.track(element, toolUseId);
    },
    [cards, toolUseId],
  );
}

const NO_CARDS: ReadonlySet<string> = new Set();
const noSubscription = (): (() => void) => () => {};
const noCards = (): ReadonlySet<string> => NO_CARDS;

/** For the composer's agent list: which cards show now, and how to reach one. */
export function useSubagentCards(): {
  onScreen: ReadonlySet<string>;
  reveal: (toolUseId: string) => boolean;
} {
  const cards = useContext(SubagentLinkContext)?.cards;
  const onScreen = useSyncExternalStore(
    cards?.subscribe ?? noSubscription,
    cards?.getVisible ?? noCards,
  );
  const reveal = useCallback(
    (toolUseId: string): boolean => cards?.reveal(toolUseId) ?? false,
    [cards],
  );
  return { onScreen, reveal };
}
