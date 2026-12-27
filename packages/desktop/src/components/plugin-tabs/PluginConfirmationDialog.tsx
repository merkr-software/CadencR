import type { ReactNode } from "react";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import {
  settleConfirmation,
  usePluginTabRuntimeStore,
  type PluginConfirmation,
} from "@/lib/plugin-tabs/runtime-store";
import { mergeActionLabel, mergeMethodLabel } from "@/lib/pr-merge";

interface Words {
  title: string;
  description: string;
  confirm: string;
  /** What it is about, as the plugin asked for it. */
  subject: string;
  details: string[];
}

function wordsOf(request: PluginConfirmation, t: UiTranslator): Words {
  const name = request.pluginName;
  if (request.kind === "open")
    return {
      title: t(
        "customTabs.pluginTabExternalOpenDialog.openLinkInYourBrowser",
        "Open link in your browser?",
      ),
      description: t("customTabs.externalOpen.description", "{{name}} wants to open this page:", {
        name,
      }),
      confirm: t("customTabs.externalOpen.confirm", "Open link"),
      subject: request.url,
      details: [],
    };
  const { action, method, number, repository, deletesBranch } = request;
  const what = mergeActionLabel(action, { queue: null }, t);
  return {
    title: `${what} #${number}`,
    description: t(
      "customPages.confirmMerge.description",
      "The {{name}} plugin asks for this, in your name, on this repository:",
      { name },
    ),
    confirm: what,
    subject: repository.replace(/^https:\/\//, ""),
    details: [
      ...(method ? [mergeMethodLabel(method, t)] : []),
      ...(deletesBranch
        ? [t("customPages.confirmMerge.deletesBranch", "Its branch is deleted afterwards")]
        : []),
    ],
  };
}

/**
 * Asks the user for what a plugin cannot do on its own: open a link, merge a
 * pull request. One request at a time per plugin view; closing the dialog
 * declines. It suppresses native views while open, so the guest can't cover it.
 */
export function PluginConfirmationDialog({ instanceId }: { instanceId: string }): ReactNode {
  const { t } = useUiTranslation();
  const request = usePluginTabRuntimeStore(
    (state) => state.confirmations.find((entry) => entry.instanceId === instanceId) ?? null,
  );
  if (!request) return null;
  const { title, description, confirm, subject, details } = wordsOf(request, t);
  return (
    <ConfirmDialog
      key={request.id}
      open
      onOpenChange={(open) => {
        if (!open) settleConfirmation(request.id, false);
      }}
      title={title}
      description={description}
      confirmText={confirm}
      // The plugin chooses when it asks, maybe while the user sends a prompt.
      submitShortcut={false}
      onConfirm={() => settleConfirmation(request.id, true)}
    >
      <div className="rounded-md border border-border bg-[var(--surface-sunken)] px-3 py-2 text-[12px]">
        <p className="font-mono break-all text-foreground">{subject}</p>
        {details.map((detail) => (
          <p key={detail} className="mt-1 text-muted-foreground">
            {detail}
          </p>
        ))}
      </div>
    </ConfirmDialog>
  );
}
