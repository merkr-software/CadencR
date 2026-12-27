import type { ReactElement } from "react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";

/** Another member, how many rounds they all run, and what the run costs as it stands. */
export function VirtualSkillMembersFooter({
  count,
  min,
  byHand,
  rounds,
  onRoundsChange,
  onAdd,
}: {
  count: number;
  min: number;
  /** The members are typed in the prompt, where they are changed too. */
  byHand: boolean;
  rounds: number;
  /** Adds to the rounds. Absent when they are typed in the prompt. */
  onRoundsChange?: (change: number) => void;
  onAdd: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-x-3 border-t border-border/60 text-[11px] text-muted-foreground">
      {!byHand ? (
        <button
          type="button"
          className="composer-instrument -ml-2 gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={onAdd}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          {t("conversation.composer.virtualSkillMembers.add", "Add a member")}
        </button>
      ) : count < min ? (
        <span className="text-[var(--acc-yellow)]" role="alert">
          {t(
            "conversation.composer.virtualSkillMembers.atLeast",
            "At least {{min}} members are needed",
            { min },
          )}
        </span>
      ) : (
        <span>
          {t("conversation.composer.virtualSkillMembers.typed", "Members typed in your prompt")}
        </span>
      )}
      {onRoundsChange && <RoundsStepper rounds={rounds} onChange={onRoundsChange} />}
      <span
        className="ml-auto pr-1.5 tabular-nums"
        title={t(
          "conversation.composer.virtualSkillMembers.costHint",
          "Each member runs its turns on your own accounts and their quotas. This conversation's agent writes the briefs and the report on top.",
        )}
      >
        {rounds === 1
          ? t("conversation.composer.virtualSkillMembers.costOneRound", {
              count,
              defaultValue_one: "{{count}} agent × 1 round = {{count}} turn",
              defaultValue_other: "{{count}} agents × 1 round = {{count}} turns",
            })
          : t("conversation.composer.virtualSkillMembers.cost", {
              agents: count,
              rounds,
              count: count * rounds,
              defaultValue_one: "{{agents}} agents × {{rounds}} rounds = {{count}} turn",
              defaultValue_other: "{{agents}} agents × {{rounds}} rounds = {{count}} turns",
            })}
      </span>
    </div>
  );
}

function RoundsStepper({
  rounds,
  onChange,
}: {
  rounds: number;
  onChange: (change: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const title = t("conversation.composer.virtualSkillMembers.rounds", "Rounds");
  const step =
    "composer-instrument aspect-square justify-center px-0 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
  return (
    <span
      role="group"
      aria-label={title}
      className="flex items-center"
      title={t(
        "conversation.composer.virtualSkillMembers.roundsHint",
        "They work apart in the first round, then on each other's results in the next ones.",
      )}
    >
      <span className="mr-0.5">{title}</span>
      <button
        type="button"
        className={step}
        disabled={rounds <= 1}
        onClick={() => onChange(-1)}
        aria-label={t("conversation.composer.virtualSkillMembers.fewerRounds", "One round less")}
      >
        <MinusIcon className="size-3" aria-hidden />
      </button>
      <span className="min-w-4 text-center font-medium text-foreground tabular-nums">{rounds}</span>
      <button
        type="button"
        className={step}
        onClick={() => onChange(1)}
        aria-label={t("conversation.composer.virtualSkillMembers.moreRounds", "One round more")}
      >
        <PlusIcon className="size-3" aria-hidden />
      </button>
    </span>
  );
}
