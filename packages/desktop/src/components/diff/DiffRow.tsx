import { memo, useRef, type CSSProperties, type ReactElement, type RefObject } from "react";
import { useInViewport } from "@/hooks/useInViewport";
import { displayGitPath } from "@/lib/git-display-path";
import { cn } from "@/lib/utils";
import { DiffFileBlock, type DiffFileBlockProps } from "./DiffFileBlock";

interface DiffRowProps extends Omit<DiffFileBlockProps, "isVisible"> {
  scrollRef: RefObject<HTMLDivElement | null>;
}

/**
 * Stands for a row nobody has scrolled near yet: the path, in the box the
 * header and its "Loading diff…" line will fill. A header is some twenty
 * elements with tooltips, menus and subscriptions, and a branch can change
 * thousands of files: mounting them all froze the app for seconds.
 */
function DiffRowPlaceholder({ path, isCollapsed }: { path: string; isCollapsed: boolean }) {
  return (
    <>
      <div
        data-diff-row-path
        className="truncate bg-sidebar px-4 py-2.5 text-xs leading-5 text-muted-foreground"
      >
        {displayGitPath(path)}
      </div>
      {!isCollapsed && <div className="h-10 border-t border-border bg-[var(--editor-bg)]" />}
    </>
  );
}

/** The height of a placeholder, which the browser reserves without rendering it. */
const placeholderHeight = (height: string) =>
  ({ "--cadencr-intrinsic-height": height }) as CSSProperties;
const OPEN_PLACEHOLDER = placeholderHeight("5rem");
const COLLAPSED_PLACEHOLDER = placeholderHeight("2.5rem");

/**
 * One file of the diff list. The outer list is not virtualized, so each row
 * tracks its own visibility: it stays a placeholder until it first comes near
 * the screen, and `DiffFileBlock` only fetches its diff while it is there.
 * Once mounted a block stays: it may hold a comment being written.
 * The browser skips the placeholders off screen (`deferred-paint`): styled and
 * laid out, those of 2,400 files were most of the page.
 */
export const DiffRow = memo(function DiffRow({
  scrollRef,
  ...blockProps
}: DiffRowProps): ReactElement {
  const { setRef, inView } = useInViewport(scrollRef);
  const mountedRef = useRef(false);
  if (inView) mountedRef.current = true;
  const placeholder = blockProps.isCollapsed ? COLLAPSED_PLACEHOLDER : OPEN_PLACEHOLDER;
  return (
    <div
      ref={setRef}
      data-file={blockProps.file.file}
      className={cn(
        "relative isolate border-b border-border",
        !mountedRef.current && "deferred-paint",
      )}
      style={mountedRef.current ? undefined : placeholder}
    >
      {mountedRef.current ? (
        <DiffFileBlock {...blockProps} isVisible={inView} />
      ) : (
        <DiffRowPlaceholder path={blockProps.file.file} isCollapsed={blockProps.isCollapsed} />
      )}
    </div>
  );
});
