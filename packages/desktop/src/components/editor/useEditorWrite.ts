import { isAxiosError } from "axios";
import { z } from "zod";
import { EditorOperationError } from "./editor-error-message";
import { useCallback, useMemo, useRef, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { useQueryClient } from "@tanstack/react-query";
import {
  getReadFileQueryKey,
  readFile,
  useWriteFile,
  type ReadFileResponse,
} from "@/api/generated";
import { useEditorStore } from "@/stores/editor-store";
import type { EditorFileVersion } from "@/stores/editor-store-types";
import type { useFreshFileContentSync } from "./useFreshFileContentSync";
import { readFileResponseFromContent } from "./editor-file-cache";

const conflictBody = z.object({
  code: z.literal("EDITOR_FILE_CONFLICT"),
  details: z.object({ revision: z.string().min(1) }),
});

async function gitResultRevision(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface EditorWriteOptions {
  projectId: number;
  featureId: number;
  filePath: string;
  viewRef: RefObject<EditorView | null>;
  beforeWrite?: () => Promise<void>;
  sync: ReturnType<typeof useFreshFileContentSync>;
  enqueue: ReturnType<typeof useSaveQueue>["enqueue"];
}

export function useSaveQueue(featureId: number, paneId: string, filePath: string) {
  const buffer = useEditorStore(
    (s) =>
      s.features?.[featureId]?.panes[paneId]?.tabs.find((tab) => tab.filePath === filePath)?.buffer,
  );
  const changePendingWrites = useEditorStore((s) => s.changePendingWrites);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback(
    <T>(operation: () => Promise<T>): Promise<T> => {
      // Protect the exact tab even if undo makes it clean while a save is queued.
      if (buffer) changePendingWrites(featureId, paneId, buffer, 1);
      const task = queue.current.then(operation).finally(() => {
        if (buffer) changePendingWrites(featureId, paneId, buffer, -1);
      });
      // Callers surface failures; a rejected operation must not poison the queue.
      queue.current = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    [buffer, changePendingWrites, featureId, paneId],
  );
  return { buffer, enqueue };
}

function canWrite(
  state: EditorWriteOptions["sync"],
  quiet: boolean,
  confirmed: EditorFileVersion | null | undefined,
) {
  if (
    confirmed === undefined
      ? !state.conflictRef.current
      : confirmed && confirmed === state.observedVersion() && state.conflictRef.current
  )
    return true;
  if (quiet) return false;
  throw new EditorOperationError(
    "File changed on disk. Use the orange disk indicator to reload or explicitly overwrite it.",
    (t) =>
      t(
        "workspace.editor.useEditorWrite.diskChanged",
        "File changed on disk. Use the orange disk indicator to reload or explicitly overwrite it.",
      ),
  );
}

export function useEditorWrite({
  projectId,
  featureId,
  filePath,
  viewRef,
  beforeWrite,
  sync,
  enqueue,
}: EditorWriteOptions) {
  const queryClient = useQueryClient();
  const mutation = useWriteFile();
  const latest = useRef({ beforeWrite, mutate: mutation.mutateAsync, sync });
  latest.current = { beforeWrite, mutate: mutation.mutateAsync, sync };
  const params = useMemo(
    () => ({ project_id: projectId, feature_id: featureId, file_path: filePath }),
    [projectId, featureId, filePath],
  );
  const queryKey = useMemo(() => getReadFileQueryKey(params), [params]);

  const write = useCallback(
    async (quiet: boolean, overwrite = false): Promise<string | null> => {
      const view = viewRef.current;
      const confirmed = overwrite ? latest.current.sync.observedVersion() : undefined;
      return enqueue(async () => {
        if (!view || viewRef.current !== view) return null;
        if (!canWrite(latest.current.sync, quiet, confirmed)) return null;
        if (quiet && !latest.current.sync.dirtyRef.current) return null;
        // Autosave must not introduce whitespace edits while the user is typing.
        if (!quiet) await latest.current.beforeWrite?.();
        if (viewRef.current !== view) return null;
        if (!canWrite(latest.current.sync, quiet, confirmed)) return null;
        const doc = view.state.doc;
        const content = doc.toString();
        const version = confirmed ?? latest.current.sync.baseline.current;
        if (!version) throw new Error("Missing file revision. Reload before saving.");
        await queryClient.cancelQueries({ queryKey, exact: true });
        const expected_revision =
          "revision" in version ? version.revision : await gitResultRevision(version.content);
        if (viewRef.current !== view || !canWrite(latest.current.sync, quiet, confirmed))
          return null;
        const { revision } = await latest.current
          .mutate({ data: { ...params, content, expected_revision } })
          .catch((error: unknown) => {
            if (viewRef.current === view && isAxiosError(error)) {
              const conflict = conflictBody.safeParse(error.response?.data);
              if (conflict.success)
                latest.current.sync.markConflict(conflict.data.details.revision);
            }
            throw error;
          });
        // Discard reads begun before/during our write, then verify disk again.
        await queryClient.cancelQueries({ queryKey, exact: true });
        if (viewRef.current === view) latest.current.sync.markSaved(doc, revision);
        const lineCount = doc.lines - Number(doc.line(doc.lines).length === 0);
        queryClient.setQueryData<ReadFileResponse>(queryKey, (previous) =>
          readFileResponseFromContent(content, revision, lineCount, previous),
        );
        void queryClient.invalidateQueries({ queryKey, exact: true });
        return content;
      });
    },
    [enqueue, params, queryClient, queryKey, viewRef],
  );

  const reload = useCallback(async () => {
    const view = viewRef.current;
    const doc = view?.state.doc;
    return enqueue(async () => {
      if (!view || viewRef.current !== view) return;
      await queryClient.cancelQueries({ queryKey, exact: true });
      const result = await readFile(params);
      await queryClient.cancelQueries({ queryKey, exact: true });
      if (viewRef.current !== view || view.state.doc !== doc) {
        throw new EditorOperationError(
          "The buffer changed while reloading. Your edits were kept; reload again when ready.",
          (t) =>
            t(
              "workspace.editor.useEditorWrite.bufferChanged",
              "The buffer changed while reloading. Your edits were kept; reload again when ready.",
            ),
        );
      }
      latest.current.sync.reload(result.content, result.revision);
      queryClient.setQueryData(queryKey, result);
    });
  }, [enqueue, params, queryClient, queryKey, viewRef]);

  return useMemo(() => ({ write, reload }), [write, reload]);
}
