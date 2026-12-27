import * as React from "react";

type ItemContent = (index: number, data?: unknown, context?: unknown) => unknown;

interface VirtuosoHandleMock {
  scrollTo: (options: ScrollToOptions) => void;
  scrollToIndex: (location: { index: "LAST" | number } | number) => void;
  scrollIntoView: (location: { index: number }) => void;
}

interface VirtuosoProps {
  totalCount?: number;
  data?: unknown[];
  itemContent?: ItemContent;
  components?: {
    Header?: (props: { context?: unknown }) => React.ReactNode;
    Footer?: (props: { context?: unknown }) => React.ReactNode;
  };
  context?: unknown;
  scrollerRef?: (ref: HTMLElement | null) => void;
  atBottomStateChange?: (atBottom: boolean) => void;
  totalListHeightChanged?: (height: number) => void;
  style?: React.CSSProperties;
  className?: string;
  role?: React.AriaRole;
  "aria-label"?: string;
  tabIndex?: number;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onWheel?: React.WheelEventHandler<HTMLDivElement>;
  "data-testid"?: string;
}

/** Lets a test play a height report of the list, on its root. */
function useHeightReports(
  rootRef: React.RefObject<HTMLDivElement | null>,
  onHeight: ((height: number) => void) | undefined,
): void {
  const onHeightRef = React.useRef(onHeight);
  onHeightRef.current = onHeight;
  React.useEffect(() => {
    const root = rootRef.current;
    const report = (event: Event): void => {
      const detail = (event as CustomEvent<{ height: number }>).detail;
      onHeightRef.current?.(detail?.height ?? 0);
    };
    root?.addEventListener("virtuoso-total-height-change", report);
    return () => root?.removeEventListener("virtuoso-total-height-change", report);
  }, [rootRef]);
}

function renderRows(
  count: number,
  itemContent: ItemContent | undefined,
  data: unknown[] | undefined,
  context: unknown,
): React.ReactNode[] {
  return Array.from({ length: count }, (_, index) =>
    React.createElement(
      "div",
      { key: index, "data-virtuoso-row-index": index },
      itemContent ? (itemContent(index, data?.[index], context) as React.ReactNode) : null,
    ),
  );
}

export const Virtuoso = React.forwardRef<VirtuosoHandleMock, VirtuosoProps>(function VirtuosoMock(
  {
    totalCount,
    data,
    itemContent,
    components,
    context,
    scrollerRef,
    atBottomStateChange,
    totalListHeightChanged,
    style,
    className,
    role,
    "aria-label": ariaLabel,
    tabIndex,
    onKeyDown,
    onWheel,
    "data-testid": testId,
  },
  ref,
) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const atBottomChangeRef = React.useRef(atBottomStateChange);
  atBottomChangeRef.current = atBottomStateChange;

  const pinToBottom = React.useCallback((): void => {
    const root = rootRef.current;
    if (!root) return;
    root.scrollTop = root.scrollHeight;
    atBottomChangeRef.current?.(true);
  }, []);
  React.useImperativeHandle(
    ref,
    () => ({
      scrollTo: ({ top }) => {
        const root = rootRef.current;
        if (root && top != null) root.scrollTop = top;
      },
      scrollToIndex: (location) => {
        const index = typeof location === "number" ? location : location.index;
        if (index === "LAST") pinToBottom();
      },
      scrollIntoView: () => undefined,
    }),
    [pinToBottom],
  );
  React.useEffect(() => {
    scrollerRef?.(rootRef.current);
    return () => scrollerRef?.(null);
  }, [scrollerRef]);
  useHeightReports(rootRef, totalListHeightChanged);

  const count = data?.length ?? totalCount ?? 0;
  const header = components?.Header
    ? React.createElement(components.Header, { context } as { context?: unknown })
    : null;
  const footer = components?.Footer
    ? React.createElement(components.Footer, { context } as { context?: unknown })
    : null;
  return React.createElement(
    "div",
    {
      ref: rootRef,
      "data-testid": testId ?? "virtuoso-mock",
      className,
      style,
      role,
      "aria-label": ariaLabel,
      tabIndex,
      onKeyDown,
      onWheel,
    },
    header,
    // Real Virtuoso renders its rows inside this list.
    React.createElement(
      "div",
      { "data-testid": "virtuoso-item-list" },
      ...renderRows(count, itemContent, data, context),
    ),
    footer,
  );
});

interface GroupedVirtuosoProps {
  groupCounts: number[];
  groupContent: (groupIndex: number) => React.ReactNode;
  itemContent: (index: number, groupIndex: number) => React.ReactNode;
}

/** Every group's header, then its rows: nothing is left out for being off screen. */
export const GroupedVirtuoso = React.forwardRef<VirtuosoHandleMock, GroupedVirtuosoProps>(
  function GroupedVirtuosoMock({ groupCounts, groupContent, itemContent }, ref) {
    const nothing = (): void => undefined;
    React.useImperativeHandle(ref, () => ({
      scrollTo: nothing,
      scrollToIndex: nothing,
      scrollIntoView: nothing,
    }));
    let index = 0;
    const groups = groupCounts.map((count, groupIndex) => {
      const rows = Array.from({ length: count }, () => {
        const row = index++;
        return React.createElement(React.Fragment, { key: row }, itemContent(row, groupIndex));
      });
      return React.createElement("div", { key: groupIndex }, groupContent(groupIndex), rows);
    });
    return React.createElement("div", { "data-testid": "virtuoso-mock" }, groups);
  },
);
