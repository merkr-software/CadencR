import { useId, type ReactElement } from "react";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { normalizeOptions, UiField } from "@/components/generative-ui/registry-controls";
import {
  useControlValue,
  useUiInteractive,
  type UiComponentArgs,
} from "@/components/generative-ui/ui-interaction";

export function UiRadioGroup({ props, bindings }: UiComponentArgs<"RadioGroup">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const options = normalizeOptions(props.options);
  const [value, setValue] = useControlValue(props.value ?? "", bindings?.value);
  return (
    <UiField id={id} label={props.label} description={props.description}>
      <RadioGroup id={id} value={value} onValueChange={setValue} disabled={!interactive}>
        {options.map((option, index) => {
          const itemId = `${id}-${index}`;
          return (
            <div key={option.value} className="flex items-start gap-2">
              <RadioGroupItem id={itemId} value={option.value} className="mt-0.5" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <label htmlFor={itemId} className="text-sm text-foreground">
                  {option.label}
                </label>
                {option.description && (
                  <p className="text-xs text-muted-foreground">{option.description}</p>
                )}
              </div>
            </div>
          );
        })}
      </RadioGroup>
    </UiField>
  );
}

export function UiSlider({ props, bindings }: UiComponentArgs<"Slider">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const min = props.min ?? 0;
  const max = Math.max(props.max ?? 100, min + 1);
  const [value, setValue] = useControlValue(props.value ?? min, bindings?.value);
  const clamped = Math.min(Math.max(value, min), max);
  return (
    <UiField id={id} label={props.label} description={props.description}>
      <div className="flex items-center gap-3">
        <Slider
          id={id}
          min={min}
          max={max}
          step={props.step ?? 1}
          value={[clamped]}
          disabled={!interactive}
          onValueChange={([next]) => {
            if (next !== undefined) setValue(next);
          }}
          className="max-w-80"
        />
        <span className="min-w-12 text-right text-xs tabular-nums text-foreground">
          {clamped}
          {props.unit ?? ""}
        </span>
      </div>
    </UiField>
  );
}

function selectedValues(value: string | string[] | null | undefined): string[] {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

export function UiToggleGroup({ props, bindings }: UiComponentArgs<"ToggleGroup">): ReactElement {
  const id = useId();
  const interactive = useUiInteractive();
  const options = normalizeOptions(props.options);
  const [value, setValue] = useControlValue(props.value ?? null, bindings?.value);
  const items = options.map((option) => (
    <ToggleGroupItem
      key={option.value}
      value={option.value}
      title={option.description ?? undefined}
    >
      {option.label}
    </ToggleGroupItem>
  ));
  return (
    <UiField id={id} label={props.label} description={props.description}>
      {props.multiple ? (
        <ToggleGroup
          id={id}
          type="multiple"
          value={selectedValues(value)}
          onValueChange={setValue}
          disabled={!interactive}
        >
          {items}
        </ToggleGroup>
      ) : (
        <ToggleGroup
          id={id}
          type="single"
          value={selectedValues(value)[0] ?? ""}
          onValueChange={(next) => setValue(next === "" ? null : next)}
          disabled={!interactive}
        >
          {items}
        </ToggleGroup>
      )}
    </UiField>
  );
}
