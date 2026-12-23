import type { ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useUiTranslation } from "@/lib/i18n/ui";

/** A switch that keeps the confirmed state, locked beside a spinner, while a write is on its way. */
export function SavingSwitch({
  id,
  checked,
  onCheckedChange,
  disabled = false,
  saving,
  ariaLabel,
}: {
  id?: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  saving: boolean;
  ariaLabel?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      {saving && (
        <LoaderCircle
          aria-label={t("common.savingStatus", "Saving")}
          className="size-3.5 animate-spin"
        />
      )}
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled || saving}
        aria-label={ariaLabel}
        aria-busy={saving}
      />
    </span>
  );
}
