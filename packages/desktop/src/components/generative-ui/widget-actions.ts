import { toast } from "@/lib/toast";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import { openFileParams } from "@/lib/generative-ui/catalog-actions";
import { checkWorkspacePath } from "@/lib/generative-ui/workspace-path";
import type { UiTranslator } from "@/lib/i18n/ui";

/** An action the conversation cannot run here (no conversation, no editor, no terminal). */
export function toastUnavailable(t: UiTranslator): void {
  toast.error(
    t("conversation.stream.generativeUi.unavailable", "This works only inside a conversation."),
  );
}

/** An action whose params failed the catalog's schema. */
export function toastInvalidAction(t: UiTranslator): void {
  toast.error(
    t(
      "conversation.stream.generativeUi.invalidAction",
      "The interactive UI asked for an action it is not allowed to run.",
    ),
  );
}

/**
 * Opens the workspace file an `openFile` action names (a widget's or a
 * `cadencr-html` visual's), or says why it cannot: bad params, no editor,
 * or a path outside the conversation's workspace.
 */
export function openWorkspaceFile(
  actions: ConversationUiActions | null,
  params: unknown,
  t: UiTranslator,
): void {
  const parsed = openFileParams.safeParse(params);
  if (!parsed.success) return toastInvalidAction(t);
  if (!actions?.openFile) return toastUnavailable(t);
  const checked = checkWorkspacePath(parsed.data.path, actions.workspaceRoot);
  if (!checked.ok) {
    toast.error(
      t("conversation.stream.generativeUi.fileRefused", "Cannot open {{path}}: {{reason}}", {
        path: parsed.data.path,
        reason: checked.reason,
      }),
    );
    return;
  }
  actions.openFile(checked.path, parsed.data.line ?? undefined, parsed.data.column ?? undefined);
}
