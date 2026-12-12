import { useUiTranslation } from "@/lib/i18n/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircleIcon, XIcon } from "lucide-react";

import { KbdChord } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import { hasActionModifier, recordKeyPress, type RecordedCombo } from "@/lib/shortcuts/combo";
import { formatCombo, formatKey, PLATFORM_IS_MAC } from "@/lib/shortcuts/format";
import { beginShortcutRecording } from "@/lib/shortcuts/recording";
import type { ShortcutKey } from "@/lib/shortcuts/registry";
import { cn } from "@/lib/utils";

export interface ShortcutRecorderProps {
  /** The combo bound now, or null when none is. */
  value: ShortcutKey[] | null;
  /** Called with a combo the user typed and `validate` accepted. */
  onRecord: (keys: ShortcutKey[]) => void;
  /**
   * Why `combo` can't be used, or null when it can. See
   * `useRegistryConflictCheck` for the app-shortcut clash every caller wants.
   */
  validate?: (combo: RecordedCombo) => string | null;
  /** Shows a remove button while a combo is bound. */
  onClear?: () => void;
  /**
   * Refuse a combo without ⌘/Ctrl or ⌃ (or Alt off macOS), the default. Turn
   * off only where a bare key can't be typing (a scope that owns the keyboard).
   */
  requireModifier?: boolean;
  disabled?: boolean;
  /** The new binding is on its way: a spinner replaces the remove button. */
  saving?: boolean;
  /** Names what the combo is for, for assistive tech. */
  label: string;
}

/**
 * Shows a combo and, once pressed, records the next one typed. While it
 * listens the app's shortcuts stand down (`beginShortcutRecording`), Escape
 * cancels and focus leaving it stops; a refused combo stays unrecorded with
 * the reason underneath. The value is controlled: the recorder shows what the
 * caller confirms, never what it just captured.
 */
export function ShortcutRecorder(props: ShortcutRecorderProps): ReactNode {
  const { value, onClear, disabled, saving, label } = props;
  const { t } = useUiTranslation();
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useRecordingListener(recording, props, setRecording, setProblem);

  return (
    <div className="flex min-w-0 items-start gap-1">
      <div className="flex min-w-0 flex-col items-end gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={label}
          aria-pressed={recording}
          disabled={disabled || saving}
          onClick={() => {
            setProblem(null);
            setRecording((on) => !on);
          }}
          onBlur={() => setRecording(false)}
          className={cn(
            "h-7 min-w-28 justify-center px-2",
            recording && "border-primary text-primary",
          )}
        >
          {recording ? (
            <span className="animate-pulse text-xs">
              {t("shortcuts.recorder.pressKeys", "Press keys…")}
            </span>
          ) : value ? (
            <KbdChord keys={formatCombo(value)} />
          ) : (
            <span className="text-xs text-muted-foreground">
              {t("shortcuts.recorder.record", "Record shortcut")}
            </span>
          )}
        </Button>
        {problem && <p className="max-w-64 text-right text-xs text-destructive">{problem}</p>}
      </div>
      {onClear && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          disabled={!value || disabled || saving}
          aria-label={t("shortcuts.recorder.clear", "Remove the shortcut")}
          onClick={onClear}
        >
          {saving ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" />
          ) : (
            <XIcon className="size-3.5" />
          )}
        </Button>
      )}
    </div>
  );
}

/** Captures keydowns at window capture while `recording`, ahead of every other handler. */
function useRecordingListener(
  recording: boolean,
  props: ShortcutRecorderProps,
  setRecording: (recording: boolean) => void,
  setProblem: (problem: string | null) => void,
): void {
  const { t } = useUiTranslation();
  // The latest callbacks, so callers needn't memoize them.
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect((): (() => void) | undefined => {
    if (!recording) return undefined;
    const endRecording = beginShortcutRecording();
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setProblem(null);
        setRecording(false);
        return;
      }
      const press = recordKeyPress(event);
      if (press.status === "pending") return;
      const { validate, onRecord, requireModifier = true } = propsRef.current;
      const reason =
        press.status === "unsupported"
          ? t("shortcuts.recorder.unsupportedKey", "This key can't be used in a shortcut.")
          : requireModifier && !hasActionModifier(press.combo.keys)
            ? t("shortcuts.recorder.needsModifier", "Hold {{modifiers}} with the key.", {
                modifiers: actionModifierGlyphs(),
              })
            : (validate?.(press.combo) ?? null);
      setProblem(reason);
      if (reason !== null || press.status !== "recorded") return;
      setRecording(false);
      onRecord(press.combo.keys);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("keydown", onKeyDown, true);
      endRecording();
    };
  }, [recording, setProblem, setRecording, t]);
}

function actionModifierGlyphs(): string {
  const modifiers = PLATFORM_IS_MAC ? ["mod", "ctrl"] : ["mod", "alt"];
  return modifiers.map(formatKey).join(" / ");
}
