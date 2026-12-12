import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { EditorBuffer, EditorFileVersion } from "@/stores/editor-store-types";
import { Text, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

interface FreshFileContentSyncOptions {
  buffer?: EditorBuffer;
  content: string | undefined;
  revision?: string;
  viewRef: RefObject<EditorView | null>;
  onDirtyChange: (dirty: boolean) => void;
}

interface Snapshot {
  doc: Text | null; // A 409 reports the revision without reading the whole file back.
  version: EditorFileVersion;
}

function snapshot(content: string, revision?: string): Snapshot {
  return {
    doc: Text.of(content.split(/\r\n?|\n/)),
    version: revision ? { revision } : { content },
  };
}

function sameVersion(a: EditorFileVersion, b: EditorFileVersion): boolean {
  return "revision" in a
    ? "revision" in b && a.revision === b.revision
    : "content" in b && a.content === b.content;
}

function useReconcile(
  baseline: RefObject<EditorFileVersion | null>,
  disk: RefObject<Snapshot | null>,
  onDirtyChange: (dirty: boolean) => void,
  buffer?: EditorBuffer,
) {
  const dirtyRef = useRef(Boolean(buffer?.doc));
  const conflictRef = useRef(false);
  const [diskChanged, setDiskChanged] = useState(false);
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;

  const reconcile = useCallback(
    (doc: Text): boolean => {
      const current = disk.current;
      if (!current) {
        // A remounted draft may precede the read, or outlive a deleted file.
        if (buffer?.doc) buffer.doc = doc;
        return dirtyRef.current;
      }
      const dirty = !current.doc || !doc.eq(current.doc);
      if (!dirty) {
        baseline.current = current.version;
        current.doc = doc;
      }
      const conflict =
        dirty &&
        (!current.doc || !baseline.current || !sameVersion(baseline.current, current.version));
      if (conflictRef.current !== conflict) {
        conflictRef.current = conflict;
        setDiskChanged(conflict);
      }
      if (buffer) {
        buffer.doc = dirty ? doc : undefined;
        buffer.baseline = dirty ? (baseline.current ?? undefined) : undefined;
      }
      if (dirtyRef.current !== dirty) {
        dirtyRef.current = dirty;
        onDirtyRef.current(dirty);
      }
      return dirty;
    },
    [baseline, disk, buffer],
  );

  return useMemo(
    () => ({ dirtyRef, conflictRef, diskChanged, reconcile }),
    [diskChanged, reconcile],
  );
}

export function useFreshFileContentSync({
  buffer,
  content,
  revision,
  viewRef,
  onDirtyChange,
}: FreshFileContentSyncOptions) {
  const baseline = useRef<EditorFileVersion | null>(buffer?.baseline ?? null);
  const disk = useRef<Snapshot | null>(null);
  const applying = useRef(false);
  const { dirtyRef, conflictRef, diskChanged, reconcile } = useReconcile(
    baseline,
    disk,
    onDirtyChange,
    buffer,
  );

  const applyDisk = useCallback(
    (view: EditorView, next: Snapshot) => {
      const doc = next.doc;
      if (!doc) return;
      baseline.current = next.version;
      disk.current = next;
      applying.current = true;
      try {
        if (!view.state.doc.eq(doc)) {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: doc },
            selection: { anchor: Math.min(view.state.selection.main.head, doc.length) },
            annotations: Transaction.addToHistory.of(false),
          });
        }
      } finally {
        applying.current = false;
      }
      reconcile(view.state.doc);
    },
    [reconcile],
  );

  useEffect(() => {
    if (content === undefined) return;
    const previous = disk.current;
    if (previous?.doc && "revision" in previous.version && revision === previous.version.revision) {
      // The cache echo of markSaved/reload already has a persistent document.
      return;
    }
    const next = snapshot(content, revision);
    disk.current = next;
    const view = viewRef.current;
    if (!baseline.current) {
      baseline.current = next.version;
    } else if (view && previous?.doc && view.state.doc.eq(previous.doc)) {
      applyDisk(view, next);
      return;
    }
    if (view) reconcile(view.state.doc);
  }, [content, revision, viewRef, applyDisk, reconcile]);

  const onDocChange = useCallback(
    (doc: Text): boolean => reconcile(doc) && !applying.current,
    [reconcile],
  );

  const markSaved = useCallback(
    (doc: Text, revision: string) => {
      baseline.current = { revision };
      disk.current = { doc, version: baseline.current };
      const view = viewRef.current;
      if (view) reconcile(view.state.doc);
    },
    [reconcile, viewRef],
  );

  const markConflict = useCallback(
    (revision: string) => {
      disk.current = { doc: null, version: { revision } };
      const view = viewRef.current;
      if (view) reconcile(view.state.doc);
    },
    [reconcile, viewRef],
  );

  const reload = useCallback(
    (content: string, revision: string) => {
      const view = viewRef.current;
      if (view) applyDisk(view, snapshot(content, revision));
    },
    [applyDisk, viewRef],
  );

  return useMemo(
    () => ({
      diskChanged,
      baseline,
      observedVersion: () => disk.current?.version ?? null,
      conflictRef,
      dirtyRef,
      onDocChange,
      markConflict,
      markSaved,
      reload,
    }),
    [diskChanged, onDocChange, markConflict, markSaved, reload],
  );
}
