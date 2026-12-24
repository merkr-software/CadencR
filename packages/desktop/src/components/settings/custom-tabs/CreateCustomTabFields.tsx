import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { UsageSegmentedControl } from "@/components/usage/UsageSegmentedControl";
import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";

/** What the dialog creates: a tab beside a conversation, or a page of the sidebar. */
export type CreatedKind = "tab" | "page";

/** The manifest bounds (`docs/CUSTOM_TABS.md` §3) the service checks the request against. */
export const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 280;

export function KindChoice({
  kind,
  disabled,
  onChange,
}: {
  kind: CreatedKind;
  disabled: boolean;
  onChange: (kind: CreatedKind) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <UsageSegmentedControl
      ariaLabel={t("customPages.create.kind", "What to create")}
      value={kind}
      options={[
        { value: "tab", label: t("customPages.create.tab", "Tab in conversations") },
        { value: "page", label: t("customPages.create.page", "Page in the sidebar") },
      ]}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

export function NameAndDescription({
  kind,
  ids,
  name,
  description,
  disabled,
  onName,
  onDescription,
}: {
  kind: CreatedKind;
  ids: { name: string; description: string };
  name: string;
  description: string;
  disabled: boolean;
  onName: (value: string) => void;
  onDescription: (value: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={ids.name} className="text-xs font-medium">
          {t("customTabs.createCustomTabDialog.name", "Name")}
        </label>
        <Input
          id={ids.name}
          autoFocus
          required
          value={name}
          onChange={(event) => onName(event.target.value)}
          placeholder={
            kind === "page"
              ? t("customPages.create.namePlaceholder", "Release checklist")
              : t("customTabs.createCustomTabDialog.changedFilesGraph", "Changed files graph")
          }
          maxLength={MAX_NAME_LENGTH}
          disabled={disabled}
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor={ids.description} className="text-xs font-medium">
            {t("customTabs.createCustomTabDialog.description", "Description")}{" "}
            <span className="font-normal text-muted-foreground">
              {t("customTabs.createCustomTabDialog.optional", "(optional)")}
            </span>
          </label>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {description.length}/{MAX_DESCRIPTION_LENGTH}
          </span>
        </div>
        <Textarea
          id={ids.description}
          value={description}
          onChange={(event) => onDescription(event.target.value)}
          placeholder={
            kind === "page"
              ? t(
                  "customPages.create.descriptionPlaceholder",
                  "What the page shows, in one sentence.",
                )
              : t(
                  "customTabs.createCustomTabDialog.whatTheTabShowsInOneSentence",
                  "What the tab shows, in one sentence.",
                )
          }
          maxLength={MAX_DESCRIPTION_LENGTH}
          rows={2}
          disabled={disabled}
          className="resize-none"
        />
      </div>
    </div>
  );
}

export function CreatedSummary({ kind }: { kind: CreatedKind }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="rounded-lg border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground">
      <p className="font-medium text-foreground">
        {t("customTabs.createCustomTabDialog.cadencrCreates", "Cadencr creates:")}
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-4">
        <li>
          {kind === "page" ? (
            <UiTrans
              i18nKey="customPages.create.starterFolder"
              defaults="a starter page (Vite, React and the Cadencr tab kit) in its own Git folder under the <path/> folder of Cadencr's app data;"
              components={{ path: <span className="font-mono">plugins/tabs</span> }}
            />
          ) : (
            <UiTrans
              i18nKey="customTabs.createCustomTabDialog.starterFolder"
              defaults="a starter tab (Vite, React and the Cadencr tab kit) in its own Git folder under the <path/> folder of Cadencr's app data;"
              components={{ path: <span className="font-mono">plugins/tabs</span> }}
            />
          )}
        </li>
        <li>
          {kind === "page"
            ? t(
                "customPages.create.project",
                "a project for it with an agent conversation, ready to build the page;",
              )
            : t(
                "customTabs.createCustomTabDialog.aProjectForItWithAnAgent",
                "a project for it with an agent conversation, ready to build the tab;",
              )}
        </li>
        <li>
          {kind === "page"
            ? t(
                "customPages.create.sidebarEntry",
                "its entry in the sidebar, switched on so you see it change as it is built.",
              )
            : t(
                "customTabs.createCustomTabDialog.theTabSwitchedOnInThatProject",
                "the tab, switched on in that project so you see it change as it is built.",
              )}
        </li>
      </ul>
    </div>
  );
}
