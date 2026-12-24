import { useId, useState, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import type { QuotaWindow } from "@/api/generated";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { SidebarLimitChoice } from "@/hooks/useSidebarLimit";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { quotaWindowLabel } from "@/lib/quota/quota-text";

/** No window has an empty id. */
const LOWEST = "";
/** Radix reads an empty value as "none selected", so the values carry a prefix. */
const toValue = (windowId: string): string => `limit:${windowId}`;
const fromValue = (value: string): string => value.slice("limit:".length);

/** Which of the provider's limits the sidebar shows. Nothing to choose with a single one. */
export function SidebarLimitPicker({
  windows,
  choice,
}: {
  windows: readonly QuotaWindow[];
  choice: SidebarLimitChoice;
}): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const labelId = useId();
  // Told here too: the panel covers most of the toast that reports a failed write.
  const [failed, setFailed] = useState(false);
  if (windows.length < 2) return null;
  // A limit the account no longer has leaves the sidebar on the lowest one.
  const shown = windows.find(({ id }) => id === choice.chosen)?.id ?? LOWEST;
  const options = [
    { id: LOWEST, label: t("quota.sidebar.lowest", "Lowest") },
    ...windows.map((window) => ({
      id: window.id,
      label: quotaWindowLabel(t, window, i18n.language),
    })),
  ];
  const choose = async (value: string): Promise<void> => {
    setFailed(false);
    // Pressing the selected one answers an empty value. It still counts: it
    // takes back a change being saved, or a limit the account no longer has.
    setFailed(!(await choice.choose((value ? fromValue(value) : shown) || null)));
  };
  return (
    <div className="mt-2 border-t border-border/70 pt-2">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span id={labelId}>{t("quota.sidebar.label", "Shown in the sidebar")}</span>
        {choice.isSaving && (
          <LoaderCircle
            role="status"
            aria-label={t("common.savingStatus", "Saving")}
            className="size-3 animate-spin"
          />
        )}
      </div>
      <ToggleGroup
        type="single"
        value={choice.isLoading ? "" : toValue(shown)}
        onValueChange={(value) => void choose(value)}
        disabled={choice.isLoading || choice.error != null}
        aria-labelledby={labelId}
        aria-busy={choice.isSaving}
        // Long names wrap: separate buttons read better than one box over several lines.
        className="gap-1 border-0 bg-transparent p-0 shadow-none"
      >
        {options.map(({ id, label }) => (
          <ToggleGroupItem
            key={id}
            value={toValue(id)}
            className="h-6 border border-border/70 px-2 text-[11px] data-[state=on]:border-foreground/40 data-[state=on]:bg-accent phone:h-11 phone:px-3"
          >
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {choice.error != null && (
        <p role="alert" className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
          {t("quota.sidebar.readFailed", "Couldn't read which limit you chose.")}{" "}
          {apiErrorMessage(choice.error, "")}
        </p>
      )}
      {failed && choice.error == null && (
        <p role="alert" className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
          {t("quota.pause.failed", "Couldn't save your choice. Try again.")}
        </p>
      )}
    </div>
  );
}
