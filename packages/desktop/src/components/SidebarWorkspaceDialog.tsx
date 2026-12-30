import { useId, useState, type FormEvent, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  isSidebarWorkspaceIcon,
  sidebarWorkspaceIcon,
  SIDEBAR_WORKSPACE_ICON_MAX_LENGTH,
  SIDEBAR_WORKSPACE_NAME_MAX_LENGTH,
  type SidebarWorkspace,
  type SidebarWorkspacePreferences,
} from "@/lib/sidebar-workspaces";
import {
  SidebarWorkspaceModelField,
  SidebarWorkspaceThemeField,
} from "./SidebarWorkspacePreferenceFields";
import { SidebarWorkspaceProfileField } from "./SidebarWorkspaceProfileField";

interface Props {
  workspace?: SidebarWorkspace;
  onClose: () => void;
  onRestoreFocus: () => void;
}

function SidebarWorkspaceIdentityFields({
  draft,
  workspaceIndex,
  invalidIcon,
  disabled,
  onChange,
}: {
  draft: SidebarWorkspacePreferences;
  workspaceIndex: number;
  invalidIcon: boolean;
  disabled: boolean;
  onChange: (patch: Partial<SidebarWorkspacePreferences>) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const nameId = useId();
  const iconId = useId();
  const iconHintId = useId();

  return (
    <div className="space-y-2">
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <label htmlFor={nameId} className="text-sm font-medium">
            {t("sidebar.workspaces.name", "Workspace name")}
          </label>
          <Input
            id={nameId}
            value={draft.name}
            maxLength={SIDEBAR_WORKSPACE_NAME_MAX_LENGTH}
            disabled={disabled}
            required
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </div>
        <div className="w-20 space-y-1.5">
          <label htmlFor={iconId} className="text-sm font-medium">
            {t("sidebar.workspaces.icon", "Icon")}
          </label>
          <Input
            id={iconId}
            value={draft.icon ?? ""}
            placeholder={sidebarWorkspaceIcon({}, workspaceIndex)}
            maxLength={SIDEBAR_WORKSPACE_ICON_MAX_LENGTH}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={iconHintId}
            aria-invalid={invalidIcon}
            className="text-center text-lg md:text-lg"
            onChange={(event) => onChange({ icon: event.target.value })}
          />
        </div>
      </div>
      <p
        id={iconHintId}
        className={invalidIcon ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
      >
        {invalidIcon
          ? t("sidebar.workspaces.iconInvalid", "Use a single emoji or character.")
          : t("sidebar.workspaces.iconHint", "Leave the icon blank to use the default.")}
      </p>
    </div>
  );
}

export function SidebarWorkspaceDialog({
  workspace,
  onClose,
  onRestoreFocus,
}: Props): ReactElement {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const { workspaces, saveWorkspace, isSaving } = useSidebarWorkspaces();
  const [draft, setDraft] = useState<SidebarWorkspacePreferences>(workspace ?? { name: "" });
  const icon = draft.icon?.trim() || undefined;
  const invalidIcon = icon !== undefined && !isSidebarWorkspaceIcon(icon);
  const workspaceIndex = workspace
    ? workspaces.findIndex(({ id }) => id === workspace.id)
    : workspaces.length;
  const ready = draft.name.trim().length > 0 && !invalidIcon && !isSaving;
  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (ready && (await saveWorkspace({ ...draft, name: draft.name.trim(), icon }, workspace))) {
      onClose();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isSaving && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          if (!phone) return;
          event.preventDefault();
          // Start inside the dialog without opening the phone's keyboard.
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {workspace
              ? t("sidebar.workspaces.configure", "Workspace settings")
              : t("sidebar.workspaces.create", "New workspace")}
          </DialogTitle>
          <DialogDescription>
            {t("sidebar.workspaces.description", "Choose defaults for this workspace.")}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" aria-busy={isSaving} onSubmit={(event) => void save(event)}>
          <SidebarWorkspaceIdentityFields
            draft={draft}
            workspaceIndex={workspaceIndex}
            invalidIcon={invalidIcon}
            disabled={isSaving}
            onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
          />
          <SidebarWorkspaceProfileField
            value={draft.defaultProfile}
            disabled={isSaving}
            onChange={(defaultProfile) => setDraft((current) => ({ ...current, defaultProfile }))}
          />
          <SidebarWorkspaceModelField
            value={draft.defaultModel}
            profile={draft.defaultProfile}
            disabled={isSaving}
            onChange={(defaultModel) => setDraft((current) => ({ ...current, defaultModel }))}
          />
          <SidebarWorkspaceThemeField
            appearance="light"
            value={draft.lightThemeId}
            disabled={isSaving}
            onChange={(lightThemeId) => setDraft((current) => ({ ...current, lightThemeId }))}
          />
          <SidebarWorkspaceThemeField
            appearance="dark"
            value={draft.darkThemeId}
            disabled={isSaving}
            onChange={(darkThemeId) => setDraft((current) => ({ ...current, darkThemeId }))}
          />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={isSaving} onClick={onClose}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button type="submit" disabled={!ready}>
              {isSaving && <LoaderCircle aria-hidden className="animate-spin" />}
              {workspace ? t("common.save", "Save") : t("common.create", "Create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
