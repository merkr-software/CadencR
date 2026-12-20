import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import type { QueuedPrompt } from "@/api/generated";
import { PromptEditor, type PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { useComposerContext } from "./ComposerContext";
import type { PromptQueueApi } from "./usePromptQueue";

/** A queued message in the composer's own editor: Enter saves, Esc cancels. */
export function QueueRowEditor({
  item,
  queue,
  onDone,
}: {
  item: QueuedPrompt;
  queue: PromptQueueApi;
  onDone: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { featureId, projectId, queueTarget, slashCommands, wsSessionId } = useComposerContext();
  const promptCommandPolicy = useWsSessionStore((state) =>
    wsSessionId ? state.sessions[wsSessionId]?.promptCommandPolicy : undefined,
  );
  const editorRef = useRef<PromptEditorHandle>(null);
  const [isEmpty, setIsEmpty] = useState(false);
  useEffect(() => editorRef.current?.focus(), []);

  const save = (): boolean => {
    const next = editorRef.current?.getText().trim();
    // A refusal is toasted by the hook; the editor stays open with the text.
    if (next) void queue.update(item.id, next).then((saved) => saved && onDone());
    return true;
  };
  // Captured: the editor's own pickers close on Esc first, and are gone by the time it bubbles.
  const cancelOnEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    if (document.querySelector("[data-composer-popover]")) return;
    event.preventDefault();
    event.stopPropagation();
    onDone();
  };

  return (
    <li className="flex flex-col gap-1.5 rounded-md bg-background/80 p-1.5">
      <div
        role="group"
        aria-label={t("conversation.composer.queueRail.editQueuedMessage", "Edit queued message")}
        onKeyDownCapture={cancelOnEscape}
        className="flex max-h-36 rounded-md border border-input px-2 py-1.5 focus-within:border-ring"
      >
        <PromptEditor
          ref={editorRef}
          initialText={item.content}
          onChange={(text) => setIsEmpty(text.trim() === "")}
          onEnterSend={save}
          onModEnterSend={save}
          localReferences={queueTarget?.kind !== "machine"}
          mentionProjectId={projectId}
          mentionFeatureId={featureId}
          slashCommands={slashCommands}
          promptCommandPolicy={promptCommandPolicy}
          className="min-h-0 flex-1 overflow-y-auto text-sm leading-[22px]"
        />
      </div>
      <span className="flex items-center justify-end gap-1.5 text-xs">
        <button
          type="button"
          className="composer-instrument text-muted-foreground"
          onClick={onDone}
        >
          {t("conversation.composer.queueRail.cancel", "Cancel")}
        </button>
        <button
          type="button"
          className="composer-instrument bg-primary/15 text-primary"
          onClick={save}
          disabled={queue.busy || isEmpty}
        >
          {t("conversation.composer.queueRail.save", "Save")}
        </button>
      </span>
    </li>
  );
}
