import { useCallback } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ConversationReferencePopover } from "@/components/ConversationReferencePopover";
import { usePicker } from "@/components/composer/picker/usePicker";
import { usePickerTrigger } from "@/components/composer/picker/usePickerTrigger";
import {
  useConversationReference,
  type ConversationReferenceItem,
} from "@/hooks/useConversationReference";
import { useWorkspaceMcpEnabled } from "@/lib/mcp-settings";
import { conversationLabel } from "../prompt-syntax";
import {
  AnchoredPopover,
  LIST_POPOVER_MAX_WIDTH,
  replaceTriggerWithReference,
} from "./trigger-utils";

function itemId(item: ConversationReferenceItem): string {
  return String(item.feature_id);
}

export function ConversationReferencePlugin({
  currentFeatureId,
}: {
  currentFeatureId: number | undefined;
}) {
  const [editor] = useLexicalComposerContext();
  const { enabled } = useWorkspaceMcpEnabled();
  const trigger = usePickerTrigger(editor, "@@");
  const reference = useConversationReference({
    currentFeatureId,
    enabled,
    trigger: trigger.trigger,
    urgent: trigger.held !== null,
    explain: trigger.missed,
  });
  const { dismiss } = trigger;
  const handlePick = useCallback(
    (item: ConversationReferenceItem) => {
      const label = conversationLabel(item.project_name, item.feature_title);
      const reference = { kind: "conversation", featureId: item.feature_id, label } as const;
      replaceTriggerWithReference(editor, "@@", reference, dismiss);
    },
    [dismiss, editor],
  );
  const { anchor, listId, selectedIndex } = usePicker({
    editor,
    trigger,
    isOpen: reference.isOpen,
    phase: reference.phase,
    items: reference.items,
    itemId,
    // The search only finds the query as written, in a title or a project name.
    preselect: true,
    onPick: handlePick,
  });

  if (!anchor) return null;
  return (
    <AnchoredPopover anchor={anchor} maxWidth={LIST_POPOVER_MAX_WIDTH}>
      <ConversationReferencePopover
        listId={listId}
        maxHeight={anchor.maxHeight}
        query={trigger.trigger?.query.trim() ?? ""}
        phase={reference.phase}
        items={reference.items}
        selectedIndex={selectedIndex}
        error={reference.error}
        disabled={!enabled}
        onSelect={handlePick}
      />
    </AnchoredPopover>
  );
}
