import { useId, type ReactElement, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  useControlValue,
  useUiInteractive,
  type UiComponentArgs,
} from "@/components/generative-ui/ui-interaction";

type RawOption = string | { value: string; label: string; description?: string | null };
export interface UiOption {
  value: string;
  label: string;
  description: string | null;
}

export function normalizeOptions(options: readonly RawOption[]): UiOption[] {
  return options.map((option) =>
    typeof option === "string"
      ? { value: option, label: option, description: null }
      : { value: option.value, label: option.label, description: option.description ?? null },
  );
}

/** A control's label and help line above it. */
export function UiField({
  id,
  label,
  description,
  children,
}: {
  id: string;
  label?: string | null;
  description?: string | null;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {label && (
        <label htmlFor={id} className="text-xs font-medium text-foreground">
          {label}
        </label>
      )}
      {children}
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
  );
}

const BUTTON_VARIANT = {
  primary: "default",
  secondary: "secondary",
  outline: "outline",
  ghost: "ghost",
  danger: "destructive",
} as const;

export function UiButton({ props, emit }: UiComponentArgs<"Button">): ReactElement {
  const interactive = useUiInteractive();
  return (
    <Button
      type="button"
      variant={BUTTON_VARIANT[props.variant ?? "primary"]}
      size={props.size === "sm" ? "xs" : "sm"}
      disabled={!interactive || props.disabled === true}
      onClick={() => emit("press")}
      className="w-fit"
    >
      {props.label}
    </Button>
  );
}

export function UiInput({ props, emit, bindings }: UiComponentArgs<"Input">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const [value, setValue] = useControlValue(props.value ?? "", bindings?.value);
  const numeric = props.type === "number";
  return (
    <UiField id={id} label={props.label} description={props.description}>
      <Input
        id={id}
        type={props.type ?? "text"}
        value={String(value)}
        placeholder={props.placeholder ?? undefined}
        disabled={!interactive}
        onChange={(event) => {
          const next = event.target.value;
          setValue(
            numeric && next.trim() !== "" && Number.isFinite(Number(next)) ? Number(next) : next,
          );
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            emit("submit");
          }
        }}
        className="h-8 text-sm"
      />
    </UiField>
  );
}

export function UiTextarea({ props, bindings }: UiComponentArgs<"Textarea">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const [value, setValue] = useControlValue(props.value ?? "", bindings?.value);
  return (
    <UiField id={id} label={props.label} description={props.description}>
      <Textarea
        id={id}
        value={value}
        rows={props.rows ?? 3}
        placeholder={props.placeholder ?? undefined}
        disabled={!interactive}
        onChange={(event) => setValue(event.target.value)}
        className="min-h-0 text-sm"
      />
    </UiField>
  );
}

export function UiSelect({ props, bindings }: UiComponentArgs<"Select">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const options = normalizeOptions(props.options);
  const [value, setValue] = useControlValue(props.value ?? "", bindings?.value);
  const known = options.some((option) => option.value === value);
  return (
    <UiField id={id} label={props.label} description={props.description}>
      <Select value={known ? value : ""} onValueChange={setValue} disabled={!interactive}>
        <SelectTrigger id={id} size="sm" className="w-full max-w-80">
          <SelectValue placeholder={props.placeholder ?? undefined} />
        </SelectTrigger>
        <SelectContent>
          {options
            .filter((option) => option.value !== "")
            .map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
    </UiField>
  );
}

function ToggleRow({
  id,
  label,
  description,
  control,
}: {
  id: string;
  label: string;
  description?: string | null;
  control: ReactNode;
}): ReactElement {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <div className="pt-0.5">{control}</div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm text-foreground">
          {label}
        </label>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
    </div>
  );
}

export function UiCheckbox({ props, bindings }: UiComponentArgs<"Checkbox">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const [checked, setChecked] = useControlValue(props.checked ?? false, bindings?.checked);
  return (
    <ToggleRow
      id={id}
      label={props.label}
      description={props.description}
      control={
        <Checkbox
          id={id}
          checked={checked}
          disabled={!interactive}
          onCheckedChange={(next) => setChecked(next === true)}
        />
      }
    />
  );
}

export function UiSwitch({ props, bindings }: UiComponentArgs<"Switch">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const [checked, setChecked] = useControlValue(props.checked ?? false, bindings?.checked);
  return (
    <ToggleRow
      id={id}
      label={props.label}
      description={props.description}
      control={
        <Switch id={id} checked={checked} disabled={!interactive} onCheckedChange={setChecked} />
      }
    />
  );
}
