import { useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, type ReactNode } from "react";
import { LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";

import type { FeatureLayout } from "@/api/generated";
import { ShortcutRecorder } from "@/components/shortcuts/ShortcutRecorder";
import { useRegistryConflictCheck } from "@/components/shortcuts/useRegistryConflictCheck";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLayoutShortcuts, type LayoutShortcutsState } from "@/hooks/useLayoutShortcuts";
import { findLayoutConflict } from "@/lib/layout-shortcuts";
import type { RecordedCombo } from "@/lib/shortcuts/combo";

interface LayoutShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layouts: FeatureLayout[];
}

/**
 * Binds a keyboard shortcut to each saved layout. A binding applies its
 * layout from anywhere in a conversation page (`LayoutShortcutBindings`).
 * A combo an app shortcut or another layout already uses is refused, with
 * the owner named.
 */
export function LayoutShortcutsDialog({
  open,
  onOpenChange,
  layouts,
}: LayoutShortcutsDialogProps): ReactNode {
  const { t } = useUiTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("workspace.tools.layoutShortcuts.title", "Layout shortcuts")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "workspace.tools.layoutShortcuts.description",
              "Press a shortcut to apply a saved layout from anywhere in a conversation.",
            )}
          </DialogDescription>
        </DialogHeader>
        <LayoutShortcutsBody layouts={layouts} />
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's content, mounted only while it is open. */
function LayoutShortcutsBody({ layouts }: { layouts: FeatureLayout[] }): ReactNode {
  const { t } = useUiTranslation();
  const state = useLayoutShortcuts();
  return (
    <>
      {state.error && (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
          {t(
            "workspace.tools.layoutShortcuts.unreadable",
            "The saved shortcuts could not be read ({{reason}}). Recording one replaces them.",
            { reason: state.error },
          )}
        </p>
      )}
      {state.isLoading ? (
        <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
          <LoaderCircleIcon className="size-4 animate-spin" />
          {t("workspace.tools.layoutShortcuts.loading", "Loading shortcuts…")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {layouts.map((layout) => (
            <LayoutShortcutRow key={layout.id} layout={layout} layouts={layouts} state={state} />
          ))}
        </ul>
      )}
    </>
  );
}

function LayoutShortcutRow({
  layout,
  layouts,
  state,
}: {
  layout: FeatureLayout;
  layouts: FeatureLayout[];
  state: LayoutShortcutsState;
}): ReactNode {
  const { t } = useUiTranslation();
  const { shortcuts, setShortcut, isSaving } = state;
  const registryConflict = useRegistryConflictCheck();
  const keys = shortcuts[String(layout.id)] ?? null;

  const validate = useCallback(
    (candidate: RecordedCombo): string | null => {
      const taken = registryConflict(candidate);
      if (taken) return taken;
      const otherId = findLayoutConflict(shortcuts, layout.id, candidate);
      const other = otherId === null ? undefined : layouts.find((l) => l.id === otherId);
      if (!other) return null;
      return t(
        "workspace.tools.layoutShortcuts.usedByLayout",
        "Already applies the layout “{{name}}”.",
        { name: other.name },
      );
    },
    [layout.id, layouts, registryConflict, shortcuts, t],
  );

  return (
    <li className="flex items-start gap-2 py-2">
      <span className="min-w-0 flex-1 truncate pt-1 text-sm">{layout.name}</span>
      <ShortcutRecorder
        value={keys}
        validate={validate}
        onRecord={(candidate) => void setShortcut(layout.id, candidate)}
        onClear={() => void setShortcut(layout.id, null)}
        saving={isSaving}
        label={t("workspace.tools.layoutShortcuts.recordFor", "Shortcut for “{{name}}”", {
          name: layout.name,
        })}
      />
    </li>
  );
}
