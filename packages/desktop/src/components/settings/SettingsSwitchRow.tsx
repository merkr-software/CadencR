import { useId, type ReactNode } from "react";
import { SavingSwitch } from "./SavingSwitch";
import { SettingsRow } from "./SettingsRow";
import { IconTile, type IconTileTint } from "./IconTile";

/**
 * Convenience wrapper around `SettingsRow` for the very common
 * "icon-tile + label + description + switch" pattern. Used by settings cards
 * such as editor preferences.
 */
export function SettingsSwitchRow({
  id,
  label,
  ariaLabel,
  align = "start",
  description,
  checked,
  onCheckedChange,
  disabled,
  saving = false,
  icon,
  iconTint = "muted",
  divided,
  className,
}: {
  id?: string;
  label: ReactNode;
  ariaLabel?: string;
  align?: "start" | "center";
  description?: ReactNode;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  /** A write is on its way: the switch keeps the confirmed state, locked, beside a spinner. */
  saving?: boolean;
  icon?: ReactNode;
  iconTint?: IconTileTint;
  divided?: boolean;
  className?: string;
}): React.JSX.Element {
  const fallbackId = useId();
  const switchId = id ?? fallbackId;

  return (
    <SettingsRow
      htmlFor={switchId}
      icon={icon ? <IconTile tint={iconTint}>{icon}</IconTile> : undefined}
      label={label}
      description={description}
      divided={divided}
      align={align}
      className={className}
      control={
        <SavingSwitch
          id={switchId}
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled}
          saving={saving}
          ariaLabel={ariaLabel}
        />
      }
    />
  );
}
