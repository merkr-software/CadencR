import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { useId, useMemo, useState } from "react";
import { AlertTriangle, ArrowUpCircle, Loader2 } from "lucide-react";
import type { PluginTabPendingUpdate, PluginTabSummary } from "@/api/generated";
import { PluginTabAccessBadge } from "@/components/plugin-tabs/PluginTabAccess";
import { accessLevelCopy } from "@/components/plugin-tabs/plugin-tab-access";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PluginTabIcon } from "@/components/plugin-tabs/PluginTabIcon";
import { WARNING_BANNER_CLASS } from "@/components/settings/SettingsWarningsBanner";
import { cn } from "@/lib/utils";
import { CustomTabPermissions } from "./CustomTabPermissions";
import { isPage } from "@/hooks/usePluginPages";
import { CustomTabUpdateChanges } from "./CustomTabUpdateChanges";
import { addedAccess, newToPlugin } from "./update-changes";
import type { ConsentRequest } from "./useCustomTabEnablement";

/**
 * The one gate between a custom tab and the user's data: what it may read,
 * which sites it may reach, what it may run and where its code comes from.
 * The wording follows the tab's level, and a tab that runs commands or native
 * code also needs an explicit acknowledgment: a listed program runs with
 * arguments the tab chooses, and most can run any code from them. Accepting
 * passes that acknowledgment on and records consent at the permissions
 * hash shown here and then flips the switch that asked for it; cancelling
 * changes nothing. Reviewing a staged marketplace update shows what the new
 * version would run instead — what changed against the installed one first,
 * new items marked — and accepting it installs that version. A part of a
 * plugin is allowed for its whole plugin: the dialog says so and, unless it
 * reviews an update, marks what the plugin is not allowed yet.
 *
 * `DialogContent` portals and hides native views (browser, other custom tabs)
 * while open, so nothing paints over the question.
 */
export function CustomTabConsentDialog({
  request,
  accepting,
  onAccept,
  onCancel,
}: {
  request: ConsentRequest | null;
  accepting: boolean;
  onAccept: (trustsCode: boolean) => void;
  onCancel: () => void;
}): React.JSX.Element {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && !accepting && onCancel()}>
      <DialogContent className="gap-0 p-0 sm:max-w-lg">
        {request ? (
          <ConsentContent
            key={request.tab.id}
            request={request}
            accepting={accepting}
            onAccept={onAccept}
            onCancel={onCancel}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ConsentContent({
  request,
  accepting,
  onAccept,
  onCancel,
}: {
  request: ConsentRequest;
  accepting: boolean;
  onAccept: (trustsCode: boolean) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const { tab, update } = request;
  // What accepting records: the staged update's permissions, else the tab's own.
  const reviewed = update ?? tab;
  // Keyed on the request: a new question starts unacknowledged.
  const [acknowledged, setAcknowledged] = useState<object | null>(null);
  const needsAcknowledgment = reviewed.access_level !== "ui";
  const trusted = acknowledged === request;
  const blocked = needsAcknowledgment && !trusted;
  // A staged update, with what it asks for that the installed version did not.
  const changes = useMemo(
    () => (update ? { update, added: addedAccess(tab, update) } : null),
    [tab, update],
  );
  const added = useMemo(() => changes?.added ?? newToPlugin(tab), [changes, tab]);
  return (
    <>
      <DialogHeader className="border-b border-border px-6 py-4">
        <div className="flex items-center gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-foreground">
            <PluginTabIcon svg={tab.icon_svg} data-testid="custom-tab-icon" />
          </span>
          <DialogTitle className="text-base font-semibold">
            {update
              ? t("customTabs.consent.updateTitle", "Update “{{name}}” to {{version}}?", {
                  name: tab.name,
                  version: update.version,
                })
              : t("customTabs.consent.allowTitle", "Allow “{{name}}”?", { name: tab.name })}
          </DialogTitle>
          <PluginTabAccessBadge
            level={reviewed.access_level}
            isPage={reviewed.page != null}
            permissions={reviewed.permissions}
          />
        </div>
        <DialogDescription className="text-xs">
          {update ? <UpdateLead tab={tab} update={update} /> : <ConsentLead tab={tab} />}
          {tab.plugin_id ? (
            <PluginNote native={!!reviewed.backend} partlyAllowed={!update && added !== null} />
          ) : null}
        </DialogDescription>
      </DialogHeader>
      <div className="max-h-[calc(var(--app-vh)*0.5)] space-y-4 overflow-y-auto px-6 py-4">
        {request.stale ? <StaleNote update={update !== null} /> : null}
        {changes ? <CustomTabUpdateChanges tab={tab} {...changes} /> : null}
        <CustomTabPermissions tab={reviewed} added={added ?? undefined} />
        {needsAcknowledgment ? (
          <NativeCodeAcknowledgment
            checked={!blocked}
            onChange={(checked) => setAcknowledged(checked ? request : null)}
          />
        ) : null}
      </div>
      <DialogFooter className="border-t border-border px-6 py-4">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={accepting}
          // Not left to the dialog: it moves the focus in when it mounts, and a
          // question that follows another reuses the one still fading out.
          autoFocus={request.unprompted}
        >
          {t("common.cancel", "Cancel")}
        </Button>
        <Button
          type="button"
          onClick={() => onAccept(needsAcknowledgment && trusted)}
          disabled={accepting || blocked}
          autoFocus={!needsAcknowledgment && !request.unprompted}
        >
          {accepting ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {update
            ? t("customTabs.consent.allowUpdate", "Allow and update")
            : request.enable
              ? t("customTabs.consent.allowEnable", "Allow and turn on")
              : t("customTabs.consent.allow", "Allow")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Where the code comes from and, by level, how far it reaches. */
function ConsentLead({ tab }: { tab: PluginTabSummary }): React.JSX.Element {
  const dir = <span className="break-all font-mono text-foreground">{tab.dir}</span>;
  switch (tab.access_level) {
    case "backend":
      return (
        <UiTrans
          i18nKey="customTabs.consent.nativeLead"
          defaults="This custom tab ships a program from <directory/> that runs on your computer with your user rights. Only allow it if you trust this code as much as an app you install."
          components={{ directory: dir }}
        />
      );
    case "commands":
      return isPage(tab) ? (
        <UiTrans
          i18nKey="customPages.consent.commandLead"
          defaults="This page runs code from <directory/> and asks Cadencr to run the programs below, which can run any code with your user rights. Only allow it if you trust this code as much as an app you install."
          components={{ directory: dir }}
        />
      ) : (
        <UiTrans
          i18nKey="customTabs.consent.commandLead"
          defaults="This custom tab runs code from <directory/> and asks Cadencr to run the programs below with arguments it chooses, which can make them run any code with your user rights. Only allow it if you trust this code as much as an app you install."
          components={{ directory: dir }}
        />
      );
    case "ui":
      return isPage(tab) ? (
        <UiTrans
          i18nKey="customPages.consent.lead"
          defaults="This page runs code from <directory/>. Only allow pages you trust: it can do what is listed below."
          components={{ directory: dir }}
        />
      ) : (
        <UiTrans
          i18nKey="customTabs.consent.uiLead"
          defaults="This custom tab runs code from <directory/>. Only allow tabs you trust: it can do what is listed below."
          components={{ directory: dir }}
        />
      );
  }
}

/** A staged update: what changes hands, and that nothing does until the user allows it. */
function UpdateLead({
  tab,
  update,
}: {
  tab: PluginTabSummary;
  update: PluginTabPendingUpdate;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const { reach } = accessLevelCopy(update.access_level, t);
  return (
    <span className="flex items-start gap-1.5">
      <ArrowUpCircle className="mt-px size-3.5 shrink-0 text-primary" aria-hidden />
      <span>
        <UiTrans
          i18nKey="customTabs.consent.verifiedUpdate"
          defaults="Version <version/> is downloaded and verified, and asks for what is listed below."
          components={{
            version: <span className="font-mono text-foreground">{update.version}</span>,
          }}
        />{" "}
        {tab.version ? (
          <UiTrans
            i18nKey="customTabs.consent.installedVersion"
            defaults="Cadencr keeps running <version/> until you allow it."
            components={{
              version: <span className="font-mono text-foreground">{tab.version}</span>,
            }}
          />
        ) : (
          t(
            "customTabs.consent.installedVersionFallback",
            "Cadencr keeps running the installed version until you allow it.",
          )
        )}
        {reach ? ` ${reach}` : ""}
      </span>
    </span>
  );
}

/** Whom a plugin's part is allowed for, and what is left of the list to decide. */
function PluginNote({
  native,
  partlyAllowed,
}: {
  native: boolean;
  partlyAllowed: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const sentences = [
    t(
      "customTabs.consent.wholePlugin",
      "What you allow holds for the whole plugin: its other parts can do the same without asking again.",
    ),
    native &&
      t("customTabs.consent.nativePartOnly", "A native program is allowed for its own part only."),
    partlyAllowed &&
      t(
        "customTabs.consent.restAllowed",
        "Only what is marked as new is not allowed for this plugin yet.",
      ),
  ];
  return <span className="mt-1.5 block">{sentences.filter(Boolean).join(" ")}</span>;
}

function NativeCodeAcknowledgment({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
        className="mt-0.5"
        autoFocus
      />
      <label htmlFor={id} className="text-xs font-medium leading-snug">
        {t(
          "customTabs.customTabConsentDialog.iTrustThisCodeToRunOn",
          "I trust this code to run on my computer with my rights.",
        )}
      </label>
    </div>
  );
}

function StaleNote({ update }: { update: boolean }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <p role="status" className={cn(WARNING_BANNER_CLASS, "flex items-start gap-2 text-xs")}>
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[var(--acc-orange)]" aria-hidden />
      <span>
        {update
          ? t(
              "customTabs.consent.staleUpdate",
              "A different update was staged while you were reviewing it. This is what it asks for now.",
            )
          : t(
              "customTabs.consent.stalePermissions",
              "The tab changed its permissions while you were reviewing them. This is the updated list.",
            )}
      </span>
    </p>
  );
}
