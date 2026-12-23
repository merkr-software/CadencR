import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useCallback, useId, useState, type FormEvent } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { setFeatureSetting, usePluginTabAuthoring, type PluginTabWorkspace } from "@/api/generated";
import { useDialogSubmitShortcut } from "@/components/git-actions/useDialogSubmitShortcut";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BLOCKING_BANNER_CLASS } from "@/components/settings/SettingsWarningsBanner";
import { apiErrorCode, apiErrorMessage, toastError } from "@/lib/api-errors";
import { invalidateByUrlPrefix } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import {
  CreatedSummary,
  KindChoice,
  NameAndDescription,
  type CreatedKind,
} from "./CreateCustomTabFields";
import { goToCustomTabWorkspace } from "./useOpenCustomTabProject";
import {
  flatLayoutState,
  LAYOUT_STATE_KEY,
  pluginTabKind,
  serializeCurrentLayoutState,
} from "@/stores/feature-layout-schema";
import { useFeatureLayoutStore, withTabAdded } from "@/stores/feature-layout-store";

/**
 * A brand-new conversation has no saved layout yet: seed it with the tab
 * (behind the agent) so the author sees it come alive as it is built. The
 * persistence hook takes the layout it first sees as already saved, so the
 * layout is saved first and only reaches the store once the backend has it;
 * a failed save leaves the conversation on its saved layout, without the tab.
 */
async function seedStarterLayout(opened: PluginTabWorkspace): Promise<void> {
  const tab = pluginTabKind(opened.plugin_id);
  const current = useFeatureLayoutStore.getState().features[opened.feature_id];
  const layout = withTabAdded(current ?? flatLayoutState(), tab, { activate: false });
  try {
    await setFeatureSetting(opened.feature_id, {
      key: LAYOUT_STATE_KEY,
      value: serializeCurrentLayoutState(layout),
    });
  } catch (error: unknown) {
    toast.error(
      translateUi(
        "customTabs.createCustomTabDialog.placementError",
        "Could not save the new tab's placement: {{error}}",
        { error: apiErrorMessage(error, translateUi("common.unknownError", "Unknown error")) },
      ),
    );
    return;
  }
  useFeatureLayoutStore.getState().addTab(opened.feature_id, tab, { activate: false });
}

function reportProjectSetupError(caught: unknown, queryClient: QueryClient): void {
  const message = apiErrorMessage(
    caught,
    translateUi("customTabs.createCustomTabDialog.createError", "Could not create the custom tab"),
  );
  toast.error(message, {
    description: translateUi(
      "customTabs.createCustomTabDialog.retrySetupHint",
      "Use “Retry setup” on the tab's card in Settings → Custom tabs.",
    ),
  });
  invalidateByUrlPrefix(queryClient, "/api/plugin-tabs").catch((error: unknown) =>
    toastError(error, translateUi("customTabs.refreshError", "Could not refresh the custom tabs")),
  );
}

/**
 * Name a new custom tab or page. The service scaffolds a starter in its own Git
 * folder, makes it a project with a conversation, consents and enables it
 * there — so the user lands next to an agent ready to build it.
 */
export function CreateCustomTabDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { t } = useUiTranslation();
  const nameId = useId();
  const descriptionId = useId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const authoring = usePluginTabAuthoring();
  const [kind, setKind] = useState<CreatedKind>("tab");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  // The dialog stays busy until the new tab's placement is saved too.
  const [placing, setPlacing] = useState(false);
  const cleanName = name.trim();
  const busy = authoring.isPending || placing;
  const incomplete = cleanName.length === 0;
  const createTab = authoring.mutateAsync;

  const finish = useCallback(
    async (opened: PluginTabWorkspace): Promise<void> => {
      setPlacing(true);
      if (kind === "tab") await seedStarterLayout(opened);
      onClose();
      reportCreated(kind);
      goToCustomTabWorkspace(navigate, queryClient, opened);
    },
    [kind, navigate, onClose, queryClient],
  );

  const fail = useCallback(
    (caught: unknown): void => {
      if (apiErrorCode(caught) !== "PLUGIN_TAB_PROJECT_SETUP_FAILED") {
        setError({ cause: caught });
        return;
      }
      // The tab's folder exists; only its project is missing. Its card (shown
      // once the list refreshes) offers "Retry setup", which finishes it.
      onClose();
      reportProjectSetupError(caught, queryClient);
    },
    [onClose, queryClient],
  );

  const create = useCallback((): void => {
    if (incomplete || busy) return;
    setError(null);
    const clean = description.trim();
    createTab({
      data: {
        name: cleanName,
        ...(clean ? { description: clean } : {}),
        ...(kind === "page" ? { page: true } : {}),
      },
    })
      .then(finish)
      .catch(fail);
  }, [busy, cleanName, createTab, description, fail, finish, incomplete, kind]);

  useDialogSubmitShortcut({ open: true, enabled: !incomplete && !busy, onSubmit: create });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    create();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-lg">
        <CreateHeader kind={kind} />
        <form onSubmit={submit} className="space-y-5 px-6 py-5" noValidate>
          <KindChoice kind={kind} disabled={busy} onChange={setKind} />
          <NameAndDescription
            kind={kind}
            ids={{ name: nameId, description: descriptionId }}
            name={name}
            description={description}
            disabled={busy}
            onName={setName}
            onDescription={setDescription}
          />
          <CreatedSummary kind={kind} />
          {error ? (
            <CreateErrorAlert
              message={apiErrorMessage(
                error.cause,
                t(
                  "customTabs.createCustomTabDialog.createError",
                  "Could not create the custom tab",
                ),
              )}
            />
          ) : null}
          <CreateControls kind={kind} busy={busy} disabled={incomplete || busy} onClose={onClose} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CreateHeader({ kind }: { kind: CreatedKind }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <DialogHeader className="border-b border-border px-6 py-4">
      <DialogTitle className="text-base font-semibold">{createLabel(kind, t)}</DialogTitle>
      <DialogDescription>
        {kind === "page"
          ? t(
              "customPages.create.description",
              "A page is a small web app with its own entry in the sidebar, for the whole workspace. Name it and Cadencr sets up everything to build it with an agent.",
            )
          : t(
              "customTabs.createCustomTabDialog.aCustomTabIsASmallWeb",
              "A custom tab is a small web app shown beside Agent, Terminal and Git. Name it and Cadencr sets up everything to build it with an agent.",
            )}
      </DialogDescription>
    </DialogHeader>
  );
}

function createLabel(kind: CreatedKind, t: UiTranslator): string {
  return kind === "page"
    ? t("customPages.create.title", "Create page")
    : t("customTabs.createCustomTabDialog.createCustomTab", "Create custom tab");
}

function reportCreated(kind: CreatedKind): void {
  if (kind === "page") {
    toast.success(translateUi("customPages.create.created", "Page created"), {
      description: translateUi(
        "customPages.create.createdDescription",
        "It is in the sidebar. Tell the agent what it should show.",
      ),
    });
    return;
  }
  toast.success(translateUi("customTabs.createCustomTabDialog.created", "Custom tab created"), {
    description: translateUi(
      "customTabs.createCustomTabDialog.createdDescription",
      "Tell the agent what the tab should show. It builds the tab with you.",
    ),
  });
}

function CreateControls({
  kind,
  busy,
  disabled,
  onClose,
}: {
  kind: CreatedKind;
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
            : createLabel(kind, t)}
        </Button>
      </DialogFooter>
      <p aria-live="polite" className="sr-only">
        {busy
          ? t(
              "customTabs.createCustomTabDialog.creatingStatus",
              "Creating the custom tab and opening its conversation.",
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
