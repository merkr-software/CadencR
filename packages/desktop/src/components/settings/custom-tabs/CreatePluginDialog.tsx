import { useCallback, useId, useState, type FormEvent } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { useDialogSubmitShortcut } from "@/components/git-actions/useDialogSubmitShortcut";
import { DialogSubmitHint } from "@/components/KbdShortcut";
import { BLOCKING_BANNER_CLASS } from "@/components/settings/SettingsWarningsBanner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { CreatedSummary } from "./CreatedSummary";
import { NameAndDescription } from "./CreatePluginFields";
import { PluginPartsChoice } from "./CreatePluginParts";
import { createdKind, DEFAULT_PLUGIN_PARTS } from "./plugin-parts";
import { createErrorMessage, useCreatePlugin } from "./useCreatePlugin";

/**
 * Name a new plugin and choose what it contains. The service scaffolds a
 * starter in its own Git folder, makes it a project with a conversation,
 * consents and enables it there — so the user lands next to an agent ready to
 * build it.
 */
export function CreatePluginDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const nameId = useId();
  const descriptionId = useId();
  const [parts, setParts] = useState(DEFAULT_PLUGIN_PARTS);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const { create, busy, error } = useCreatePlugin(onClose);
  const cleanName = name.trim();
  const incomplete = cleanName.length === 0 || parts.size === 0;

  const submit = useCallback((): void => {
    if (incomplete || busy) return;
    create({ name: cleanName, description, parts });
  }, [busy, cleanName, create, description, incomplete, parts]);

  useDialogSubmitShortcut({ open: true, enabled: !incomplete && !busy, onSubmit: submit });

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    submit();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-lg">
        <CreateHeader />
        <form onSubmit={onSubmit} className="space-y-5 px-6 py-5" noValidate>
          <NameAndDescription
            ids={{ name: nameId, description: descriptionId }}
            name={name}
            description={description}
            disabled={busy}
            onName={setName}
            onDescription={setDescription}
          />
          <PluginPartsChoice parts={parts} disabled={busy} onChange={setParts} />
          {parts.size > 0 ? <CreatedSummary kind={createdKind(parts)} /> : null}
          {error ? <CreateErrorAlert message={createErrorMessage(error.cause)} /> : null}
          <CreateControls busy={busy} disabled={incomplete || busy} onClose={onClose} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CreateHeader(): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <DialogHeader className="border-b border-border px-6 py-4">
      <DialogTitle className="text-base font-semibold">
        {t("customPlugins.create.title", "Create plugin")}
      </DialogTitle>
      <DialogDescription>
        {t(
          "customPlugins.create.description",
          "A plugin adds something of your own to Cadencr. Name it, choose what it contains, and Cadencr sets up everything to build it with an agent.",
        )}
      </DialogDescription>
    </DialogHeader>
  );
}

function CreateControls({
  busy,
  disabled,
  onClose,
}: {
  busy: boolean;
  disabled: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          {t("common.cancel", "Cancel")}
        </Button>
        <Button type="submit" disabled={disabled}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy
            ? t("customTabs.createCustomTabDialog.creating", "Creating…")
            : t("customPlugins.create.title", "Create plugin")}
          {busy ? null : <DialogSubmitHint />}
        </Button>
      </DialogFooter>
      <p aria-live="polite" className="sr-only">
        {busy
          ? t(
              "customPlugins.create.creatingStatus",
              "Creating the plugin and opening its conversation.",
            )
          : ""}
      </p>
    </>
  );
}

function CreateErrorAlert({ message }: { message: string }): React.JSX.Element {
  return (
    <div role="alert" className={cn(BLOCKING_BANNER_CLASS, "flex items-start gap-2 text-xs")}>
      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-[var(--acc-red)]" aria-hidden />
      <p className="min-w-0 flex-1 break-words">{message}</p>
    </div>
  );
}
