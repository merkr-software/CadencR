import { useCallback } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { FileMentionPopover } from "@/components/FileMentionPopover";
import { usePicker } from "@/components/composer/picker/usePicker";
import { usePickerTrigger } from "@/components/composer/picker/usePickerTrigger";
import { useFileMention, type MentionItem } from "@/hooks/useFileMention";
import { rememberPickedFile } from "../picked-files";
import type { FileReference } from "../prompt-syntax";
import {
  AnchoredPopover,
  LIST_POPOVER_MAX_WIDTH,
  replaceTriggerWithReference,
} from "./trigger-utils";

interface MentionPluginProps {
  projectId: number | undefined;
  featureId: number | undefined;
}

function itemId(item: MentionItem): string {
  return item.path;
}

export function MentionPlugin({ projectId, featureId }: MentionPluginProps) {
  const [editor] = useLexicalComposerContext();
  const trigger = usePickerTrigger(editor, "@");
  const query = trigger.trigger?.query ?? null;
  const mention = useFileMention({
    projectId,
    featureId,
    query,
    urgent: trigger.held !== null,
  });
  const { dismiss } = trigger;
  const handlePick = useCallback(
    ({ path }: MentionItem) => {
      const reference: FileReference = { kind: "file", path, isDir: path.endsWith("/") };
      rememberPickedFile(reference);
      replaceTriggerWithReference(editor, "@", reference, dismiss);
    },
    [dismiss, editor],
  );
  const { anchor, listId, selectedIndex } = usePicker({
    editor,
    trigger,
    isOpen: mention.isOpen,
    phase: mention.phase,
    items: mention.items,
    itemId,
    preselect: mention.namesFirst,
    onPick: handlePick,
  });

  if (!anchor) return null;
  return (
    <AnchoredPopover anchor={anchor} maxWidth={LIST_POPOVER_MAX_WIDTH}>
      <FileMentionPopover
        listId={listId}
        query={query ?? ""}
        phase={mention.phase}
        items={mention.items}
        isGuess={mention.phase === "ready" && mention.items.length > 0 && !mention.namesFirst}
        selectedIndex={selectedIndex}
        onSelect={handlePick}
        maxHeight={anchor.maxHeight}
        error={mention.error}
        gaps={mention.gaps}
      />
    </AnchoredPopover>
  );
}
