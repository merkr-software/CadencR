import {
  createElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  DIFFS_TAG_NAME,
  FileDiff as PierreFileDiff,
  VirtualizedFileDiff as PierreVirtualizedFileDiff,
  areOptionsEqual,
  getSingularPatch,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type FileDiffOptions,
  type SelectedLineRange,
  type VirtualFileMetrics,
} from "@pierre/diffs";
import { renderDiffChildren, templateRender, useVirtualizer } from "@pierre/diffs/react";
import {
  countTextLines,
  recordPierreCleaned,
  recordPierreCreated,
  recordPierreRenderCompleted,
  recordPierreRenderStarted,
} from "@/lib/diff-render-diagnostics";

import { DIFF_UNSAFE_CSS } from "./diff-css";

/** What a diff looks like everywhere in CadencR: the Git tab, conversations and plugins. */
export const DIFF_LOOK = {
  diffIndicators: "classic",
  lineDiffType: "word",
  maxLineDiffLength: 300,
  tokenizeMaxLineLength: 500,
  unsafeCSS: DIFF_UNSAFE_CSS,
  onPostRender: (_node: HTMLElement, instance: { __id: string }, phase: string): void => {
    if (phase !== "unmount") recordPierreRenderCompleted(instance.__id);
  },
} as const satisfies FileDiffOptions<unknown>;

interface PierreDiffProps<LAnnotation> {
  /** One file's patch. */
  patch: string;
  /** The patch as already read, for who completed it. */
  parsed?: FileDiffMetadata;
  options: FileDiffOptions<LAnnotation>;
  lineAnnotations?: DiffLineAnnotation<LAnnotation>[];
  renderAnnotation?: (annotation: DiffLineAnnotation<LAnnotation>) => ReactNode;
  renderHeaderPrefix?: (fileDiff: FileDiffMetadata) => ReactNode;
  renderHeaderMetadata?: (fileDiff: FileDiffMetadata) => ReactNode;
  /** Lines of this file to show as picked. */
  selectedLines?: SelectedLineRange | null;
  className?: string;
  /** What goes in the slots the library keeps, besides annotations and headers. */
  children?: ReactNode;
}

type PierreDiffInstance<LAnnotation> =
  | PierreFileDiff<LAnnotation>
  | PierreVirtualizedFileDiff<LAnnotation>;

function cleanUpManagedPierreHost<LAnnotation>(
  instance: PierreDiffInstance<LAnnotation> | null,
  container: HTMLElement | null,
): void {
  const cleanupStartedAt = performance.now();
  instance?.cleanUp();
  if (instance) recordPierreCleaned(instance.__id, performance.now() - cleanupStartedAt);
  // Clear managed shadow DOM so StrictMode cannot retain an orphaned virtualized placeholder.
  container?.shadowRoot?.replaceChildren();
}

const VIRTUAL_FILE_METRICS: Partial<VirtualFileMetrics> = {
  hunkLineCount: 80,
  lineHeight: 19,
  diffHeaderHeight: 38,
  hunkSeparatorHeight: 32,
};

/** One file's diff, drawn by Pierre in an instance React can mount twice (StrictMode). */
export function PierreDiff<LAnnotation>({
  patch,
  parsed,
  options,
  lineAnnotations,
  renderAnnotation,
  renderHeaderPrefix,
  renderHeaderMetadata,
  selectedLines,
  className,
  children,
}: PierreDiffProps<LAnnotation>) {
  const fileDiff = useMemo(() => parsed ?? getSingularPatch(patch), [patch, parsed]);
  const virtualizer = useVirtualizer();
  const instanceRef = useRef<PierreDiffInstance<LAnnotation> | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const fileDiffRef = useRef(fileDiff);
  const optionsRef = useRef(options);
  const lineAnnotationsRef = useRef(lineAnnotations);
  fileDiffRef.current = fileDiff;
  optionsRef.current = options;
  lineAnnotationsRef.current = lineAnnotations;

  const ref = useCallback(
    (node: HTMLElement | null): void => {
      if (!node) {
        cleanUpManagedPierreHost(instanceRef.current, containerRef.current);
        instanceRef.current = null;
        containerRef.current = null;
        return;
      }
      if (instanceRef.current) return;
      containerRef.current = node;
      const currentOptions = optionsRef.current;
      const instance = virtualizer
        ? new PierreVirtualizedFileDiff(
            currentOptions,
            virtualizer,
            VIRTUAL_FILE_METRICS,
            undefined,
            true,
          )
        : new PierreFileDiff(currentOptions, undefined, true);
      instanceRef.current = instance;
      recordPierreCreated(instance.__id, patch.length, countTextLines(patch));
      recordPierreRenderStarted(instance.__id);
      instance.hydrate({
        fileDiff: fileDiffRef.current,
        fileContainer: node,
        lineAnnotations: lineAnnotationsRef.current,
      });
    },
    [virtualizer],
  );

  useLayoutEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    const forceRender = !areOptionsEqual(instance.options, options);
    instance.setOptions(options);
    if (
      virtualizer &&
      instance instanceof PierreVirtualizedFileDiff &&
      instance.fileDiff !== fileDiff
    ) {
      const virtualizedInstance = instance as PierreVirtualizedFileDiff<LAnnotation>;
      // Keep the virtualized instance + host element alive across live patch
      // updates. Re-keying by patch content disconnects the old instance while
      // the scroll window still points into it; the replacement then combines
      // a stale `bufferBefore` with lines rendered from index 0, leaving a huge
      // empty band until the next user scroll.
      //
      // `prepareCodeViewItem` swaps the target and resets Pierre's layout cache
      // without touching the DOM. `rerender` then lets the outer Virtualizer
      // capture the OLD visible-line anchor before it renders the new target.
      virtualizedInstance.prepareCodeViewItem(fileDiff, virtualizedInstance.top ?? 0);
      virtualizedInstance.setLineAnnotations(lineAnnotations ?? []);
      recordPierreRenderStarted(instance.__id);
      virtualizedInstance.rerender();
      return;
    }
    recordPierreRenderStarted(instance.__id);
    instance.render({ forceRender, fileDiff, lineAnnotations });
  }, [fileDiff, lineAnnotations, options, virtualizer]);
  useLayoutEffect(() => {
    if (selectedLines === undefined) return;
    instanceRef.current?.setSelectedLines(selectedLines, { notify: false });
  }, [selectedLines]);
  const getHoveredLine = useCallback(() => instanceRef.current?.getHoveredLine(), []);

  return createElement(
    DIFFS_TAG_NAME,
    { ref, className },
    templateRender(
      renderDiffChildren({
        fileDiff: fileDiff as FileDiffMetadata,
        renderCustomHeader: undefined,
        renderHeaderPrefix,
        renderHeaderMetadata,
        renderAnnotation,
        renderGutterUtility: undefined,
        lineAnnotations,
        getHoveredLine,
      }),
      undefined,
    ),
    children,
  );
}
