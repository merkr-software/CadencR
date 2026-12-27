import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { ScrollTextIcon, ShieldCheckIcon, ShieldIcon, XIcon } from "lucide-react";
import type { ReadOnlyGuarantee, SkillMembers } from "@/api/generated";
import type { RuntimeProviderOption } from "@/api/agentRuntime";
import { ModelMetaChip, type Provider } from "@/components/agent-session/ModelMetaChip";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { resolveVirtualSkillCatalogTarget } from "@/lib/virtual-skill-catalog";
import type { VirtualSkillConfigUpdate } from "@/lib/virtual-skill-config";
import type { TypedSkillFlags } from "@/lib/virtual-skill-flags";
import {
  memberFor,
  memberLetter,
  readOnlyGuarantee,
  suggestMember,
  type VirtualSkillMember,
} from "@/lib/virtual-skill-members";
import { nextThinkingEffort, thinkingEffortLabel } from "@/shared/thinking-effort";
import { useSkillAgentCatalog } from "./useSkillAgentCatalog";
import { useWizardShortcut } from "./useSkillWizardFocus";
import { VirtualSkillMembersFooter } from "./VirtualSkillMembersFooter";

type MembersUpdate = (members: readonly VirtualSkillMember[]) => VirtualSkillMember[];

const NO_MEMBERS: readonly VirtualSkillMember[] = [];

/**
 * Who takes part in a skill that puts one task to several models: a line per
 * member with the composer's own model and effort instruments and, when they
 * only read, what holds them to it; then how many rounds they run and what that
 * costs, before it is sent.
 */
export function VirtualSkillMembers({
  members: pinned = NO_MEMBERS,
  rounds: pinnedRounds,
  typed,
  needs,
  machine,
  onChange,
  shortcutsActive,
}: {
  members: readonly VirtualSkillMember[] | undefined;
  rounds: number | undefined;
  /** Written by hand in the prompt: shown as they are, they run instead. */
  typed: TypedSkillFlags;
  needs: SkillMembers;
  /** The other machine they run on, when the conversation lives there. */
  machine: string | undefined;
  onChange: (config: VirtualSkillConfigUpdate) => void;
  /** The wizard holds focus: the model and effort chords set the focused member. */
  shortcutsActive: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { providers, pickerProviders, placeholder } = useSkillAgentCatalog(machine);
  const [focused, setFocused] = useState(0);
  const byHand = typed.members.length > 0;
  const members = byHand ? typed.members : pinned;
  const update = (change: MembersUpdate): void =>
    onChange((current) => ({ ...current, members: change(current.members ?? NO_MEMBERS) }));
  const shortcutRow = Math.min(focused, members.length - 1);

  return (
    <div
      role="region"
      aria-label={t("conversation.composer.virtualSkillMembers.title", "Members")}
      data-skill-members
      className="flex min-w-0 flex-col rounded-md border border-border/60 bg-background/70 py-0.5 pr-1 pl-2.5"
    >
      {placeholder ??
        (members.length === 0 ? (
          <NoAgents />
        ) : (
          <MembersList count={members.length}>
            {byHand
              ? members.map((member, index) => (
                  <TypedMemberRow
                    key={memberLetter(index)}
                    letter={memberLetter(index)}
                    member={member}
                    providers={providers}
                    readOnly={needs.read_only}
                  />
                ))
              : members.map((member, index) => (
                  <MemberRow
                    // A member is its place in the list: two can run the same model.
                    key={memberLetter(index)}
                    letter={memberLetter(index)}
                    member={member}
                    providers={providers}
                    pickerProviders={pickerProviders}
                    readOnly={needs.read_only}
                    shortcutsActive={shortcutsActive && index === shortcutRow}
                    onFocus={() => setFocused(index)}
                    onChange={(change) =>
                      update((current) =>
                        current.map((entry, place) => (place === index ? change(entry) : entry)),
                      )
                    }
                    onRemove={
                      members.length > needs.min
                        ? () => update((current) => current.filter((_, place) => place !== index))
                        : undefined
                    }
                  />
                ))}
          </MembersList>
        ))}
      {!placeholder && members.length > 0 && (
        <VirtualSkillMembersFooter
          count={members.length}
          min={needs.min}
          byHand={byHand}
          rounds={typed.rounds ?? pinnedRounds ?? needs.rounds}
          onRoundsChange={
            typed.rounds
              ? undefined
              : (change) =>
                  onChange((current) => ({
                    ...current,
                    rounds: Math.max(1, (current.rounds ?? needs.rounds) + change),
                  }))
          }
          onAdd={() =>
            update((current) => {
              const next = suggestMember(providers, current);
              return next ? [...current, next] : [...current];
            })
          }
        />
      )}
    </div>
  );
}

function NoAgents(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <p className="py-1.5 text-[11.5px] text-[var(--acc-yellow)]" role="alert">
      {t(
        "conversation.composer.virtualSkillMembers.noAgents",
        "No agent is available on this machine. Set one up in Settings.",
      )}
    </p>
  );
}

/** Lines shown before the list scrolls. */
const VISIBLE_MEMBERS = 8;

/**
 * As many members as the user wants: past a handful they scroll, half a line
 * showing there are more, so the prompt under them stays on screen.
 */
function MembersList({ count, children }: { count: number; children: ReactNode }): ReactElement {
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef(count);
  useEffect(() => {
    // A member added past the last line in view would seem not to be there.
    if (count > previous.current) list.current?.scrollTo({ top: list.current.scrollHeight });
    previous.current = count;
  }, [count]);
  return (
    <div
      ref={list}
      className={cn(
        "flex min-w-0 flex-col",
        // The scrollbar overlays the content: keep the remove buttons clear of it.
        count > VISIBLE_MEMBERS && "max-h-[14.875rem] overflow-y-auto pr-4",
      )}
    >
      {children}
    </div>
  );
}

function MemberRow({
  letter,
  member,
  providers,
  pickerProviders,
  readOnly,
  shortcutsActive,
  onFocus,
  onChange,
  onRemove,
}: {
  letter: string;
  member: VirtualSkillMember;
  providers: RuntimeProviderOption[];
  pickerProviders: Provider[];
  /** The skill holds its members to reading: say how. */
  readOnly: boolean;
  shortcutsActive: boolean;
  onFocus: () => void;
  onChange: (change: (member: VirtualSkillMember) => VirtualSkillMember) => void;
  /** Absent when the skill needs every member left. */
  onRemove?: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const { provider, thinkingLevels } = resolveVirtualSkillCatalogTarget(providers, member);
  useWizardShortcut("agent-model-picker", () => setPickerOpen(true), shortcutsActive);
  useWizardShortcut(
    "agent-thinking",
    () =>
      onChange((current) => {
        const thinking = nextThinkingEffort(thinkingLevels, current.thinking);
        return thinking ? { ...current, thinking } : current;
      }),
    shortcutsActive && thinkingLevels.length > 0,
  );
  const removeLabel = t(
    "conversation.composer.virtualSkillMembers.remove",
    "Remove member {{letter}}",
    { letter },
  );
  return (
    <div
      role="group"
      aria-label={t("conversation.composer.virtualSkillMembers.member", "Member {{letter}}", {
        letter,
      })}
      onFocus={onFocus}
      // In a narrow pane the model's name gives way, not the effort beside it.
      className="flex min-w-0 items-center gap-1 [&>div>div:first-child]:min-w-0 [&>div>div:first-child>button]:shrink"
    >
      <MemberLetter letter={letter} />
      <ModelMetaChip
        variant="instrument"
        showShortcuts={shortcutsActive}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        selection={member}
        pickerProviders={pickerProviders}
        // Provider and model are written together from the one selection.
        canChangeProvider={false}
        onModelChange={(providerId, modelId) =>
          onChange(() => memberFor(providers, { providerId, modelId }))
        }
        currentThinkingEffort={member.thinking}
        supportedThinkingEfforts={thinkingLevels}
        onThinkingEffortChange={(thinking) => onChange((current) => ({ ...current, thinking }))}
      />
      {readOnly ? (
        <GuaranteeLabel guarantee={readOnlyGuarantee(provider)} />
      ) : (
        <span className="flex-1" />
      )}
      {onRemove ? (
        <button
          type="button"
          className="composer-instrument aspect-square justify-center px-0 text-muted-foreground hover:text-foreground"
          onClick={onRemove}
          aria-label={removeLabel}
          title={removeLabel}
        >
          <XIcon className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/** A member typed in the prompt: read back, with a word when nobody offers it. */
function TypedMemberRow({
  letter,
  member,
  providers,
  readOnly,
}: {
  letter: string;
  member: VirtualSkillMember;
  providers: RuntimeProviderOption[];
  readOnly: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { provider, model } = resolveVirtualSkillCatalogTarget(providers, member);
  return (
    <div className="flex h-7 min-w-0 items-center gap-1 text-[12px]">
      <MemberLetter letter={letter} />
      <span className="min-w-0 truncate px-2 font-medium">
        {provider?.label ?? member.providerId} · {model?.label ?? member.modelId}
        {member.thinking ? ` · ${thinkingEffortLabel(member.thinking)}` : null}
      </span>
      {model ? (
        readOnly && <GuaranteeLabel guarantee={readOnlyGuarantee(provider)} />
      ) : (
        <span className="ml-auto shrink-0 pr-1.5 text-[11px] text-[var(--acc-yellow)]">
          {t("conversation.composer.virtualSkillMembers.unknown", "Not available here")}
        </span>
      )}
    </div>
  );
}

function MemberLetter({ letter }: { letter: string }): ReactElement {
  return (
    <span
      aria-hidden
      className="w-4 shrink-0 font-mono text-[11px] font-semibold text-muted-foreground"
    >
      {letter}
    </span>
  );
}

const GUARANTEES: Record<
  ReadOnlyGuarantee,
  { icon: typeof ShieldIcon; label: (t: UiTranslator) => string; hint: (t: UiTranslator) => string }
> = {
  sandbox: {
    icon: ShieldCheckIcon,
    label: (t) => t("conversation.composer.virtualSkillMembers.sandbox", "Read-only sandbox"),
    hint: (t) =>
      t(
        "conversation.composer.virtualSkillMembers.sandboxHint",
        "The system blocks the agent's own edits and shell commands from writing to your files.",
      ),
  },
  mode: {
    icon: ShieldIcon,
    label: (t) => t("conversation.composer.virtualSkillMembers.mode", "Read-only mode"),
    hint: (t) =>
      t(
        "conversation.composer.virtualSkillMembers.modeHint",
        "The agent refuses file edits. Its shell commands follow your permission rules and are not sandboxed.",
      ),
  },
  instructions: {
    icon: ScrollTextIcon,
    label: (t) => t("conversation.composer.virtualSkillMembers.instructions", "Asked not to write"),
    hint: (t) =>
      t(
        "conversation.composer.virtualSkillMembers.instructionsHint",
        "This agent has no read-only mode: only the prompt tells it not to change your files.",
      ),
  },
};

/** What keeps the member from writing; the one that is only asked stands out. */
function GuaranteeLabel({ guarantee }: { guarantee: ReadOnlyGuarantee }): ReactElement {
  const { t } = useUiTranslation();
  const { icon: Icon, label, hint } = GUARANTEES[guarantee];
  return (
    <span
      data-read-only={guarantee}
      title={hint(t)}
      className={cn(
        "ml-auto flex shrink-0 items-center gap-1 pr-1 text-[11px]",
        guarantee === "instructions" ? "text-[var(--acc-yellow)]" : "text-muted-foreground",
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="@max-[30rem]:sr-only">{label(t)}</span>
      <span className="sr-only">. {hint(t)}</span>
    </span>
  );
}
