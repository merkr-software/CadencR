import { useCallback, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import type { PluginEntry } from "./plugin-entries";
import type { Disclosure } from "./PluginCard";
import { PluginEntryCard, type PluginPageControls } from "./PluginEntryCard";

/**
 * The cards, virtualized against the Settings page's own scroller: a card is
 * as tall as its open details, so it scrolls with the page rather than in a
 * box of its own.
 */
export function PluginList({
  entries,
  controls,
}: {
  entries: PluginEntry[];
  controls: PluginPageControls;
}): React.JSX.Element {
  // `undefined` until the anchor mounts; `null` when nothing above it scrolls.
  const [scroller, setScroller] = useState<HTMLElement | null | undefined>(undefined);
  const anchor = useCallback((node: HTMLDivElement | null) => {
    if (node) setScroller(scrollParentOf(node));
  }, []);
  const disclosureOf = useDisclosures();
  return (
    <div ref={anchor}>
      {scroller === undefined ? null : (
        <Virtuoso
          customScrollParent={scroller ?? undefined}
          useWindowScroll={scroller === null}
          data={entries}
          computeItemKey={(_, entry) => entry.key}
          increaseViewportBy={600}
          itemContent={(index, entry) => (
            <div className={index > 0 ? "pt-2" : ""}>
              <PluginEntryCard
                entry={entry}
                controls={controls}
                disclosureOf={disclosureOf}
                alone={entries.length === 1}
              />
            </div>
          )}
        />
      )}
    </div>
  );
}

/** The nearest ancestor that scrolls vertically. Read once, when the list mounts. */
function scrollParentOf(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/** Kept by the list, so a card scrolled out of it and back stays as the user left it. */
function useDisclosures(): (key: string, openAtFirst: boolean) => Disclosure {
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  return useCallback(
    (key, openAtFirst) => ({
      expanded: chosen.get(key) ?? openAtFirst,
      onExpandedChange: (open) => setChosen((previous) => new Map(previous).set(key, open)),
    }),
    [chosen],
  );
}
