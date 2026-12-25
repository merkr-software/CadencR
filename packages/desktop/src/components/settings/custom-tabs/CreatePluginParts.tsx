import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { UsageSegmentedControl } from "@/components/usage/UsageSegmentedControl";
import { isDesktopShell } from "@/lib/desktop-bridge";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { PLUGIN_PARTS, pluginPartLabel, type PluginPart } from "./plugin-parts";

function partHint(part: PluginPart, t: UiTranslator): string {
  switch (part) {
    case "tab":
      return t("customPlugins.create.tabHint", "Shown beside Agent, Terminal and Git.");
    case "page":
      return t("customPlugins.create.pageHint", "One entry for the whole workspace.");
    case "provider":
      return t("customPlugins.create.providerHint", "Connects another coding agent to Cadencr.");
    case "theme":
      return t("customPlugins.create.themeHint", "Starts as a copy of the theme you use now.");
  }
}

/** Which parts a new plugin starts with. More can be added later in its folder. */
export function PluginPartsChoice(props: {
  parts: ReadonlySet<PluginPart>;
  disabled: boolean;
  onChange: (parts: ReadonlySet<PluginPart>) => void;
}): React.JSX.Element {
  // A plugin of parts can register a program run as an agent: never from a
  // remote device, which creates a tab or a page alone.
  return isDesktopShell() ? <AnyParts {...props} /> : <OnePart {...props} />;
}

type ChoiceProps = React.ComponentProps<typeof PluginPartsChoice>;

function AnyParts({ parts, disabled, onChange }: ChoiceProps): React.JSX.Element {
  const { t } = useUiTranslation();
  const baseId = useId();
  const toggle = (part: PluginPart, wanted: boolean): void => {
    const next = new Set(parts);
    if (wanted) next.add(part);
    else next.delete(part);
    onChange(next);
  };
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-xs font-medium">
        {t("customPlugins.create.parts", "What it contains")}
      </legend>
      <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
        {PLUGIN_PARTS.map((part) => {
          const id = `${baseId}-${part}`;
          return (
            <div key={part} className="flex items-start gap-2">
              <Checkbox
                id={id}
                className="mt-px"
                checked={parts.has(part)}
                aria-describedby={`${id}-hint`}
                onCheckedChange={(checked) => toggle(part, checked === true)}
              />
              <div className="min-w-0 text-xs">
                <label htmlFor={id} className="font-medium">
                  {pluginPartLabel(part, t)}
                </label>
                <p id={`${id}-hint`} className="text-muted-foreground">
                  {partHint(part, t)}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      {parts.size === 0 ? (
        <p role="status" className="text-xs text-[var(--acc-orange)]">
          {t("customPlugins.create.noPart", "Choose at least one.")}
        </p>
      ) : null}
    </fieldset>
  );
}

const REMOTE_PARTS = ["tab", "page"] as const;

function OnePart({ parts, disabled, onChange }: ChoiceProps): React.JSX.Element {
  const { t } = useUiTranslation();
  const chosen = parts.has("page") ? "page" : "tab";
  return (
    <div className="space-y-2">
      <UsageSegmentedControl
        ariaLabel={t("customPlugins.create.parts", "What it contains")}
        value={chosen}
        options={REMOTE_PARTS.map((part) => ({ value: part, label: pluginPartLabel(part, t) }))}
        disabled={disabled}
        onChange={(part) => onChange(new Set([part]))}
      />
      <p className="text-xs text-muted-foreground">
        {partHint(chosen, t)}{" "}
        {t(
          "customPlugins.create.remoteHint",
          "Other plugins are created on the computer Cadencr runs on.",
        )}
      </p>
    </div>
  );
}
