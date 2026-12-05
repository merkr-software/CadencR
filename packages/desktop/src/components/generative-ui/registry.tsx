import type {
  ComponentRegistry,
  ComponentRenderer,
  ComponentRenderProps,
} from "@json-render/react";
import { memo, type ReactElement } from "react";
import { AlertTriangleIcon } from "lucide-react";
import type { z } from "zod";
import { Skeleton } from "@/components/ui/skeleton";
import { UiTable } from "@/components/generative-ui/UiTable";
import {
  UiRadioGroup,
  UiSlider,
  UiToggleGroup,
} from "@/components/generative-ui/registry-choice-controls";
import {
  UiButton,
  UiCheckbox,
  UiInput,
  UiSelect,
  UiSwitch,
  UiTextarea,
} from "@/components/generative-ui/registry-controls";
import {
  UiBadge,
  UiCallout,
  UiCodeSnippet,
  UiHeading,
  UiMetric,
  UiProgress,
  UiText,
} from "@/components/generative-ui/registry-display";
import { UiChecklistItem, UiFileRef, UiOptionCard } from "@/components/generative-ui/registry-ide";
import {
  UiCard,
  UiCollapsible,
  UiGrid,
  UiSeparator,
  UiStack,
  UiTabs,
} from "@/components/generative-ui/registry-layout";
import {
  useUiInteractionMode,
  type UiComponent,
  type UiProps,
} from "@/components/generative-ui/ui-interaction";
import { uiComponents, type UiComponentName } from "@/lib/generative-ui/ui-components";
import { useUiTranslation } from "@/lib/i18n/ui";

const IMPLEMENTATIONS: { [K in UiComponentName]: UiComponent<K> } = {
  Stack: UiStack,
  Grid: UiGrid,
  Card: UiCard,
  Collapsible: UiCollapsible,
  Tabs: UiTabs,
  Separator: UiSeparator,
  Heading: UiHeading,
  Text: UiText,
  Badge: UiBadge,
  Callout: UiCallout,
  Metric: UiMetric,
  Table: UiTable,
  Progress: UiProgress,
  CodeSnippet: UiCodeSnippet,
  Button: UiButton,
  Input: UiInput,
  Textarea: UiTextarea,
  Select: UiSelect,
  Checkbox: UiCheckbox,
  Switch: UiSwitch,
  RadioGroup: UiRadioGroup,
  Slider: UiSlider,
  ToggleGroup: UiToggleGroup,
  FileRef: UiFileRef,
  ChecklistItem: UiChecklistItem,
  OptionCard: UiOptionCard,
};

/**
 * In a fence still being written, an element whose props are not all there
 * yet holds a skeleton line; in a finished one it says what is wrong, so a
 * bad element never takes the rest of the widget down with it.
 */
function InvalidElement({ name, detail }: { name: string; detail: string }): ReactElement {
  const { t } = useUiTranslation();
  if (useUiInteractionMode() === "streaming") return <Skeleton className="h-6 w-full" />;
  return (
    <div
      role="alert"
      title={detail}
      className="flex items-start gap-1.5 rounded-md border border-dashed border-destructive/40 px-2 py-1 text-xs text-destructive"
    >
      <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">
        {t(
          "conversation.stream.generativeUi.invalidElement",
          "{{name}} could not be shown: {{detail}}",
          {
            name,
            detail,
          },
        )}
      </span>
    </div>
  );
}

function issueSummary(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "invalid props";
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

type Parsed<K extends UiComponentName> = z.ZodSafeParseResult<UiProps<K>>;

/**
 * The registry entry for `name`: its props pass the catalog schema before
 * the component sees them. Resolved props keep their identity while nothing
 * they read changes, so each parse is cached on that object.
 */
function guarded<K extends UiComponentName>(name: K): ComponentRenderer {
  // Indexing the catalog with a generic key widens to the union of every
  // component's schema; for this `name` it is exactly `UiProps<K>`'s.
  const schema = uiComponents[name].props as unknown as z.ZodType<UiProps<K>>;
  const Implementation: UiComponent<K> = IMPLEMENTATIONS[name];
  const parses = new WeakMap<object, Parsed<K>>();
  const parse = (props: Record<string, unknown>): Parsed<K> => {
    const cached = parses.get(props);
    if (cached) return cached;
    const result = schema.safeParse(props);
    parses.set(props, result);
    return result;
  };
  function GuardedElement({ element, children, emit, bindings }: ComponentRenderProps) {
    const parsed = parse(element.props);
    if (!parsed.success) return <InvalidElement name={name} detail={issueSummary(parsed.error)} />;
    return (
      <Implementation props={parsed.data} emit={emit} bindings={bindings}>
        {children}
      </Implementation>
    );
  }
  GuardedElement.displayName = `CadencrUi(${name})`;
  return memo(GuardedElement);
}

function UnknownElement({ element }: ComponentRenderProps): ReactElement {
  return <InvalidElement name={element.type} detail="unknown component" />;
}

// No prototype: json-render looks components up by the spec's `type`, so
// `toString` or `constructor` must fall back to the unknown element.
export const uiRegistry: ComponentRegistry = Object.assign(
  Object.create(null),
  Object.fromEntries(
    (Object.keys(IMPLEMENTATIONS) as UiComponentName[]).map((name) => [name, guarded(name)]),
  ),
);

export const UnknownUiElement: ComponentRenderer = UnknownElement;
