import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import type { UseImageAttachmentsResult } from "@/hooks/useImageAttachments";
import {
  attachmentsGoneElsewhere,
  flushAttachmentChanges,
  loadSavedAttachments,
  reportLoadError,
  saveAttachmentChanges,
} from "@/lib/draft-attachment-saves";
import { takeAttachmentDraft, writeAttachmentDraft } from "@/lib/prompt-attachment-drafts";

/** Where the service keeps the files of an unsent prompt; absent, only this window does. */
export interface SavedAttachmentsSource {
  featureId: number;
  /** The conversation's settings say it has some. */
  hasSaved: boolean;
  /** While true, what leaves the composer is being sent: it stays saved until delivered. */
  sendInFlightRef: RefObject<boolean>;
}

export interface SavedAttachmentsApi {
  /** The saved files are being read: a prompt sent now would miss them. */
  isRestoring: boolean;
  /** Save what the composer holds now, once a prompt was delivered. */
  saveAttachments: () => void;
}

type Attachments = UseImageAttachmentsResult["attachments"];

/**
 * Keep unsent attachments with their conversation.
 *
 * Across mounts and conversation switches of this window they are handed over
 * in memory (`prompt-attachment-drafts`): the scope's draft is claimed on the
 * way in and handed back on the way out. An effect's cleanup runs before the
 * next scope's setup, so no render writes one conversation's attachments under
 * another's key. When this window has none, the service's are read.
 */
export function useSavedAttachments(
  scope: string,
  source: SavedAttachmentsSource | undefined,
  attachments: Attachments,
  restoreAttachments: UseImageAttachmentsResult["restoreAttachments"],
): SavedAttachmentsApi {
  const featureId = source?.featureId;
  const latest = useRef(attachments);
  latest.current = attachments;
  // What the service was told of, and the list `restoreAttachments` is
  // replacing: until it does, `attachments` says nothing of this conversation.
  const known = useRef<Attachments>([]);
  const replaced = useRef<Attachments | null>(null);
  // Whether this composer held any: then it knows better than the service.
  const held = useRef(false);

  const replaceWith = useCallback(
    (next: Attachments, nextKnown: Attachments): void => {
      replaced.current = latest.current;
      known.current = nextKnown;
      held.current = next.length > 0;
      restoreAttachments(next);
    },
    [restoreAttachments],
  );
  /** Ahead of what was attached while they loaded, which may be saved by now. */
  const adoptSaved = useCallback(
    (saved: Attachments): void => {
      const added = new Map(latest.current.map((attachment) => [attachment.id, attachment]));
      const adopted = saved.map((attachment) => {
        const own = added.get(attachment.id);
        added.delete(attachment.id);
        return own ?? attachment;
      });
      replaceWith([...adopted, ...added.values()], [...adopted, ...known.current]);
    },
    [replaceWith],
  );
  const dropGone = useCallback(
    (gone: ReadonlySet<string>): void => {
      const dropped = latest.current.filter(({ id }) => gone.has(id));
      if (dropped.length === 0) return;
      for (const { previewUrl } of dropped) URL.revokeObjectURL(previewUrl);
      const isKept = ({ id }: Attachments[number]): boolean => !gone.has(id);
      replaceWith(latest.current.filter(isKept), known.current.filter(isKept));
    },
    [replaceWith],
  );

  // Tells a *switch*, where the outgoing attachments must be cleared even if
  // the incoming conversation has none, from a fresh *mount*, where an empty
  // commit would re-render the prompt bar for nothing and, under StrictMode's
  // replayed setup, undo the restore that just happened.
  const ownedScope = useRef<string | null>(null);
  useLayoutEffect(() => {
    const stored = takeAttachmentDraft(scope);
    const switched = ownedScope.current !== null && ownedScope.current !== scope;
    if (stored.length > 0 || switched) replaceWith(stored, stored);
    ownedScope.current = scope;
    return () => writeAttachmentDraft(scope, latest.current);
  }, [replaceWith, scope]);

  const recordChanges = useCallback((): void => {
    const before = known.current;
    const now = latest.current;
    known.current = now;
    if (featureId === undefined) return;
    const ids = new Set(now.map((attachment) => attachment.id));
    const knownIds = new Set(before.map((attachment) => attachment.id));
    saveAttachmentChanges(
      featureId,
      now.filter((attachment) => !knownIds.has(attachment.id)),
      [...knownIds].filter((id) => !ids.has(id)),
    );
  }, [featureId]);
  /** At once: the app may quit just after, and what was sent must not come back. */
  const saveAttachments = useCallback((): void => {
    recordChanges();
    if (featureId !== undefined) void flushAttachmentChanges(featureId);
  }, [featureId, recordChanges]);

  const sendInFlightRef = source?.sendInFlightRef;
  useEffect(() => {
    if (attachments === replaced.current) return;
    replaced.current = null;
    if (attachments.length > 0) held.current = true;
    if (!sendInFlightRef?.current) recordChanges();
  }, [attachments, recordChanges, sendInFlightRef]);

  const hasSaved = source?.hasSaved ?? false;
  const isRestoring = useServiceRestore(featureId, hasSaved, held, adoptSaved);
  useDropGone(featureId, hasSaved, latest, dropGone);
  return useMemo(() => ({ isRestoring, saveAttachments }), [isRestoring, saveAttachments]);
}

/** Its workspace on screen only: a hidden one would hold a second copy for nobody. */
function useServiceRestore(
  featureId: number | undefined,
  hasSaved: boolean,
  held: RefObject<boolean>,
  adoptSaved: (saved: Attachments) => void,
): boolean {
  const active = useSettledWorkspaceActive();
  const [isRestoring, setIsRestoring] = useState(false);
  useEffect(() => {
    if (!active || featureId === undefined || !hasSaved || held.current) return undefined;
    let left = false;
    const request = new AbortController();
    setIsRestoring(true);
    loadSavedAttachments(featureId, request.signal)
      .then(
        (saved) => {
          if (!left && saved.length > 0) adoptSaved(saved);
        },
        (error: unknown) => {
          if (!left) reportLoadError(featureId, error);
        },
      )
      .finally(() => {
        if (!left) setIsRestoring(false);
      });
    return () => {
      left = true;
      request.abort();
      setIsRestoring(false);
    };
  }, [active, adoptSaved, featureId, hasSaved, held]);
  return isRestoring;
}

/**
 * The service holds none any more while this composer still shows some: a pane
 * of the agents page or another device sent them, and they must not leave twice.
 */
function useDropGone(
  featureId: number | undefined,
  hasSaved: boolean,
  shown: RefObject<Attachments>,
  dropGone: (gone: ReadonlySet<string>) => void,
): void {
  useEffect(() => {
    if (featureId === undefined || hasSaved || shown.current.length === 0) return undefined;
    let left = false;
    attachmentsGoneElsewhere(featureId).then(
      (gone) => {
        if (!left) dropGone(gone);
      },
      // Nobody waits on it: the files stay on the composer, for the user to take off.
      () => undefined,
    );
    return () => {
      left = true;
    };
  }, [dropGone, featureId, hasSaved, shown]);
}
