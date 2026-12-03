import {
  useRef,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { Loader2Icon } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useListFeatureLabels } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { sortLabels } from "@/lib/feature-labels";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface FeatureLabelEditorProps {
  value: string;
  /** The editor suggests the labels of this project. */
  projectId: number;
  isSaving: boolean;
  trigger: ReactNode;
  onChange: (value: string) => void;
  /**
   * Save the current draft. Accepts an optional `override` so a suggestion
   * can be picked and saved in one step without waiting for the parent's
   * `value` prop to round-trip through React state.
   */
  onSave: (override?: string) => void;
  onCancel: () => void;
}

interface FeatureLabelCommandProps {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  projectId: number;
  isSaving: boolean;
  onChange: (value: string) => void;
  onSave: (override?: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onSuggestionSelect: (label: string) => void;
}

function FeatureLabelCommand({
  inputRef,
  value,
  projectId,
  isSaving,
  onChange,
  onSave,
  onKeyDown,
  onSuggestionSelect,
}: FeatureLabelCommandProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Command shouldFilter>
      <div className="border-b px-3 py-2 text-xs font-medium text-foreground">
        {t("sidebar.labelEditor.title", "Set feature label")}
      </div>
      <CommandInput
        ref={inputRef}
        value={value}
        disabled={isSaving}
        aria-label={t("sidebar.labelEditor.label", "Feature label")}
        data-ignore-feature-row-keydown
        placeholder={
          isSaving
            ? t("sidebar.labelEditor.saving", "Saving label…")
            : t("sidebar.projectFeatureRowParts.setLabel", "Set label")
        }
        className="h-9 text-xs"
        onValueChange={onChange}
        onKeyDown={onKeyDown}
      />
      <FeatureLabelSuggestions projectId={projectId} onSelect={onSuggestionSelect} />
      <div className="flex items-center justify-between gap-2 border-t p-2">
        <span className="text-[10.5px] text-muted-foreground">
          {t("sidebar.labelEditor.shortcuts", "Tab autocompletes · Enter saves · Esc cancels")}
        </span>
        <Button type="button" size="xs" disabled={isSaving} onClick={() => onSave()}>
          {isSaving && (
            <Loader2Icon
              aria-label={t("sidebar.labelEditor.loading", "Saving label")}
              className="size-3 animate-spin"
            />
          )}
          {t("sidebar.labelEditor.save", "Save")}
        </Button>
      </div>
    </Command>
  );
}

/**
 * Every label used in the project, on archived conversations too. The sidebar
 * does not hold those, so this reads the labels on their own, here, where it is
 * mounted only while a label is being edited.
 */
function FeatureLabelSuggestions({
  projectId,
  onSelect,
}: {
  projectId: number;
  onSelect: (label: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const {
    data: labels = [],
    isLoading,
    error,
  } = useListFeatureLabels({ project_id: projectId }, { query: { select: sortLabels } });
  return (
    <>
      {isLoading && (
        <div
          role="status"
          aria-busy="true"
          className="flex items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground"
        >
          <Loader2Icon className="size-3 shrink-0 animate-spin" aria-hidden />
          <span>{t("sidebar.labelEditor.loadingLabels", "Loading existing labels…")}</span>
        </div>
      )}
      {error != null && (
        <div role="alert" className="px-3 py-2 text-xs text-destructive">
          {apiErrorMessage(
            error,
            t("sidebar.labelEditor.loadFailed", "Failed to load existing labels"),
          )}
        </div>
      )}
      {labels.length > 0 && (
        <CommandList className="max-h-36">
          <CommandEmpty className="py-3 text-center text-xs">
            {t("sidebar.labelEditor.noMatches", "No matching labels.")}
          </CommandEmpty>
          <CommandGroup heading={t("sidebar.labelEditor.existingLabels", "Existing labels")}>
            {labels.map((label) => (
              <CommandItem
                key={label}
                value={label}
                className="text-xs"
                onSelect={() => onSelect(label)}
              >
                {label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      )}
    </>
  );
}

export function FeatureLabelEditor({
  value,
  projectId,
  isSaving,
  trigger,
  onChange,
  onSave,
  onCancel,
}: FeatureLabelEditorProps): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);

  function focusInput(): void {
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter") {
      // Always save the typed value. Prevent cmdk's default Enter behavior
      // (which would fire onSelect on the highlighted suggestion).
      event.preventDefault();
      event.stopPropagation();
      onSave();
      return;
    }
    if (event.key === "Tab" && !event.shiftKey) {
      // Autocomplete: if a suggestion is highlighted, fill the input with
      // it without saving. If nothing is highlighted, let Tab default
      // (move focus) so the user can reach the Save button.
      const root = event.currentTarget.closest<HTMLElement>("[cmdk-root]");
      const highlighted = root?.querySelector<HTMLElement>(
        '[cmdk-item][data-selected="true"], [cmdk-item][aria-selected="true"]',
      );
      if (!highlighted) return;
      const next = highlighted.getAttribute("data-value") ?? highlighted.textContent ?? "";
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      onChange(next);
      return;
    }
    // Don't stopPropagation for the rest — cmdk listens on the Command root
    // and needs to receive arrow keys to navigate the suggestions list.
  }

  function handleSuggestionSelect(label: string): void {
    onChange(label);
    // Save in the same gesture so arrow-down + Enter is a single step.
    onSave(label);
  }

  return (
    <Popover open>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex min-w-0"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {trigger}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-64 overflow-hidden p-0"
        data-ignore-feature-row-keydown
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onEscapeKeyDown={onCancel}
        // Radix skips this when the input already has the focus, so the input
        // must not set `autoFocus`: its text would stay unselected.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusInput();
        }}
        onInteractOutside={onCancel}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <FeatureLabelCommand
          inputRef={inputRef}
          value={value}
          projectId={projectId}
          isSaving={isSaving}
          onChange={onChange}
          onSave={onSave}
          onKeyDown={handleKeyDown}
          onSuggestionSelect={handleSuggestionSelect}
        />
      </PopoverContent>
    </Popover>
  );
}
