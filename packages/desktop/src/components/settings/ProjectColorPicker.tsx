import { useUiTranslation } from "@/lib/i18n/ui";
import { useRef, useState, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DEFAULT_PROJECT_COLOR, PROJECT_COLOR_HUES, PROJECT_COLORS } from "@/lib/project-colors";

/** Strip non-hex characters, clamp to 6 chars, lowercase. Single helper so
 *  the input handler and the read-side normalization stay in lockstep. */
function sanitizeHex(raw: string): string {
  return raw
    .replace(/[^0-9a-fA-F]/g, "")
    .slice(0, 6)
    .toLowerCase();
}

/** Where an arrow key goes from `index` in the chart, or null for another key. */
function neighbor(key: string, index: number): number | null {
  const step = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -PROJECT_COLOR_HUES,
    ArrowDown: PROJECT_COLOR_HUES,
  }[key];
  if (step === undefined) return null;
  const next = index + step;
  return next >= 0 && next < PROJECT_COLORS.length ? next : index;
}

/**
 * Project-color picker: the `PROJECT_COLORS` as a chart (a hue per column, a
 * shade per row), then the exact hex, for a color pasted from a design. A
 * finger gets bigger swatches that wrap instead of the chart.
 *
 * `value` is the hex *without* the leading `#` (the rest of the app stores
 * colors that way — see `lib/project-colors.ts`). An empty string means
 * "no override; use default".
 */
export function ProjectColorPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}): React.JSX.Element {
  return (
    <div>
      <ColorChart value={sanitizeHex(value)} onChange={onChange} />
      <HexRow value={sanitizeHex(value)} onChange={onChange} />
    </div>
  );
}

interface ColorControlProps {
  value: string;
  onChange: (next: string) => void;
}

function ColorChart({ value, onChange }: ColorControlProps): React.JSX.Element {
  const { t } = useUiTranslation();
  const shown = value || DEFAULT_PROJECT_COLOR;
  const chartRef = useRef<HTMLDivElement | null>(null);
  const selectedIndex = PROJECT_COLORS.findIndex((hex) => hex === shown);
  // One tab stop for the chart; the arrows move inside it.
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const tabStop = focusIndex ?? Math.max(selectedIndex, 0);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = neighbor(event.key, tabStop);
    if (next === null) return;
    event.preventDefault();
    chartRef.current?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };

  return (
    <div
      ref={chartRef}
      role="radiogroup"
      aria-label={t("project.colorPicker.projectColor", "Project color")}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusIndex(null);
      }}
      // 17 columns: `PROJECT_COLOR_HUES`.
      className="grid grid-cols-17 gap-1 p-4 phone:grid-cols-[repeat(auto-fill,minmax(40px,1fr))] phone:gap-1.5"
    >
      {PROJECT_COLORS.map((hex, index) => {
        const selected = hex === shown;
        return (
          <button
            key={hex}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`#${hex}`}
            tabIndex={index === tabStop ? 0 : -1}
            onFocus={() => setFocusIndex(index)}
            onClick={() => onChange(hex)}
            className={cn(
              "relative h-6 rounded-sm outline-none transition-transform duration-100 hover:z-10 hover:scale-115 phone:h-10",
              "focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-sunken)]",
              selected &&
                "z-10 ring-2 ring-foreground ring-offset-2 ring-offset-[var(--surface-sunken)]",
            )}
            style={{ backgroundColor: `#${hex}` }}
          >
            {selected && (
              <Check
                aria-hidden
                className="absolute inset-0 m-auto size-3.5 drop-shadow-[0_0_2px_rgba(0,0,0,0.6)]"
                color="white"
                strokeWidth={3}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The exact color. A typed value is saved once it is a whole color, not digit by digit. */
function HexRow({ value, onChange }: ColorControlProps): React.JSX.Element {
  const { t } = useUiTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className="size-3.5 shrink-0 rounded-full"
        style={{ backgroundColor: `#${value || DEFAULT_PROJECT_COLOR}` }}
      />
      <div className="flex items-center gap-1 font-mono">
        #
        <Input
          aria-label={t("project.colorPicker.customHex", "Custom hex")}
          placeholder={DEFAULT_PROJECT_COLOR}
          value={draft ?? value}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            const next = sanitizeHex(event.target.value);
            setDraft(next.length === 6 ? null : next);
            if (next.length === 6 && next !== value) onChange(next);
          }}
          onBlur={() => setDraft(null)}
          className="h-7 w-24 px-2 font-mono text-xs text-foreground phone:h-11"
        />
      </div>
      {value ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto h-7 px-2 text-xs phone:h-11"
          onClick={() => onChange("")}
        >
          {t("common.reset", "Reset")}
        </Button>
      ) : (
        <span>{t("project.colorPicker.default", "(default)")}</span>
      )}
    </div>
  );
}
