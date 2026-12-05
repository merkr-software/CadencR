import { useActions } from "@json-render/react";
import { useId, type ReactElement } from "react";
import { CheckIcon, FileCodeIcon, XIcon } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TonePill } from "@/components/generative-ui/TonePill";
import type { UiTone } from "@/components/generative-ui/ui-tones";
import {
  AGENT_OPTION_CARD_BASE,
  AGENT_OPTION_CARD_RESTING,
  AGENT_OPTION_CARD_SELECTED,
} from "@/components/agent-prompt-option-card";
import {
  useControlValue,
  useUiInteractionMode,
  useUiInteractive,
  type UiComponentArgs,
} from "@/components/generative-ui/ui-interaction";
import { CHECKLIST_DECISIONS, type SEVERITIES } from "@/lib/generative-ui/catalog-controls";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";

/** Opening a file only reads, so a sent (locked) widget keeps its file links. */
function FileLink({
  path,
  line,
  column,
  label,
}: {
  path: string;
  line?: number | null;
  column?: number | null;
  label?: string | null;
}): ReactElement {
  const { execute } = useActions();
  const usable = useUiInteractionMode() !== "streaming";
  const location = line ? `${path}:${line}` : path;
  return (
    <button
      type="button"
      disabled={!usable}
      title={location}
      onClick={() =>
        void execute({
          action: "openFile",
          params: { path, ...(line ? { line } : {}), ...(column ? { column } : {}) },
        })
      }
      className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm font-mono text-xs text-[var(--acc-cyan)] underline decoration-[var(--acc-cyan)]/50 underline-offset-2 outline-none hover:decoration-[var(--acc-cyan)] focus-visible:ring-[3px] focus-visible:ring-control-focus-ring disabled:no-underline"
    >
      <FileCodeIcon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{label ?? location}</span>
    </button>
  );
}

export function UiFileRef({ props }: UiComponentArgs<"FileRef">): ReactElement {
  return <FileLink path={props.path} line={props.line} column={props.column} label={props.label} />;
}

const SEVERITY_TONE: Record<(typeof SEVERITIES)[number], UiTone> = {
  info: "info",
  low: "neutral",
  medium: "warning",
  high: "danger",
  critical: "danger",
};

function decisionLabel(t: UiTranslator, decision: (typeof CHECKLIST_DECISIONS)[number]): string {
  switch (decision) {
    case "fix":
      return t("conversation.stream.generativeUi.decisionFix", "Fix");
    case "skip":
      return t("conversation.stream.generativeUi.decisionSkip", "Skip");
    case "explain":
      return t("conversation.stream.generativeUi.decisionExplain", "Explain");
  }
}

function severityLabel(t: UiTranslator, severity: (typeof SEVERITIES)[number]): string {
  switch (severity) {
    case "info":
      return t("conversation.stream.generativeUi.severityInfo", "Info");
    case "low":
      return t("conversation.stream.generativeUi.severityLow", "Low");
    case "medium":
      return t("conversation.stream.generativeUi.severityMedium", "Medium");
    case "high":
      return t("conversation.stream.generativeUi.severityHigh", "High");
    case "critical":
      return t("conversation.stream.generativeUi.severityCritical", "Critical");
  }
}

function isDecision(value: string): value is (typeof CHECKLIST_DECISIONS)[number] {
  return (CHECKLIST_DECISIONS as readonly string[]).includes(value);
}

export function UiChecklistItem({
  props,
  bindings,
}: UiComponentArgs<"ChecklistItem">): ReactElement {
  const { t } = useUiTranslation();
  const noteId = useId();
  const interactive = useUiInteractive();
  const [decision, setDecision] = useControlValue(props.decision ?? null, bindings?.decision);
  const [note, setNote] = useControlValue(props.note ?? "", bindings?.note);
  const choices = props.choices ?? CHECKLIST_DECISIONS;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        {props.severity && (
          <TonePill
            tone={SEVERITY_TONE[props.severity]}
            compact
            className={cn("mt-0.5 uppercase", props.severity === "critical" && "font-semibold")}
          >
            {severityLabel(t, props.severity)}
          </TonePill>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium text-foreground">{props.title}</span>
          {props.detail && (
            <p className="text-xs whitespace-pre-wrap text-muted-foreground">{props.detail}</p>
          )}
          {props.file && <FileLink path={props.file} line={props.line} />}
        </div>
        <ToggleGroup
          type="single"
          value={decision ?? ""}
          onValueChange={(next) => {
            // Picking a decision opens the note box: the transcript keeps its place.
            suppressAutoScrollPin();
            setDecision(isDecision(next) ? next : null);
          }}
          disabled={!interactive}
          aria-label={props.title}
        >
          {choices.map((choice) => (
            <ToggleGroupItem key={choice} value={choice}>
              {decisionLabel(t, choice)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {decision && (
        <Textarea
          id={noteId}
          value={note}
          rows={2}
          disabled={!interactive}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t(
            "conversation.stream.generativeUi.notePlaceholder",
            "Add a note (optional)",
          )}
          aria-label={t("conversation.stream.generativeUi.note", "Note")}
          className="min-h-0 text-xs"
        />
      )}
    </div>
  );
}

function TradeoffList({ items, positive }: { items: readonly string[]; positive: boolean }) {
  const Icon = positive ? CheckIcon : XIcon;
  return (
    <ul className="flex flex-col gap-0.5 text-xs">
      {items.map((item, index) => (
        <li key={index} className="flex items-start gap-1.5 text-foreground/90">
          <Icon
            className={cn(
              "mt-0.5 size-3 shrink-0",
              positive ? "text-[var(--acc-green)]" : "text-[var(--acc-red)]",
            )}
            aria-hidden
          />
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ul>
  );
}

export function UiOptionCard({
  props,
  emit,
  bindings,
}: UiComponentArgs<"OptionCard">): ReactElement {
  const { t } = useUiTranslation();
  const interactive = useUiInteractive();
  const [selected, setSelected] = useControlValue(props.selected ?? null, bindings?.selected);
  const isSelected = selected === props.value;
  return (
    <button
      type="button"
      aria-pressed={isSelected}
      disabled={!interactive}
      onClick={() => {
        setSelected(props.value);
        emit("select");
      }}
      // The question drawer's option tile (Frost styles it as glass).
      className={cn(
        AGENT_OPTION_CARD_BASE,
        "flex h-full min-w-0 flex-col gap-2 p-3 outline-none focus-visible:ring-[3px] focus-visible:ring-control-focus-ring disabled:cursor-default",
        isSelected ? AGENT_OPTION_CARD_SELECTED : AGENT_OPTION_CARD_RESTING,
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold text-foreground">{props.title}</span>
        {props.recommended && (
          <TonePill tone="info" compact>
            {t("conversation.stream.generativeUi.recommended", "Recommended")}
          </TonePill>
        )}
        {props.badges?.map((badge, index) => (
          <TonePill key={index} tone={badge.tone ?? "neutral"} compact>
            {badge.label}
          </TonePill>
        ))}
      </div>
      {props.description && (
        <p className="text-xs whitespace-pre-wrap text-muted-foreground">{props.description}</p>
      )}
      {props.pros && props.pros.length > 0 && <TradeoffList items={props.pros} positive />}
      {props.cons && props.cons.length > 0 && <TradeoffList items={props.cons} positive={false} />}
    </button>
  );
}
