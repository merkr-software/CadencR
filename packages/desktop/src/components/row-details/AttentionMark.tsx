import type { ReactElement } from "react";
import { MessageCircleQuestionIcon, ShieldAlertIcon } from "lucide-react";
import {
  effectiveGateKind,
  PENDING_KIND_TEXT_CLASS,
  triggerPendingKind,
} from "@/components/sidebar-pending-gate";
import { StatusShape } from "@/components/StatusShape";
import { useRowFeatureStatus } from "@/hooks/feature-gate-transport";
import { useFeaturePendingGate } from "@/hooks/useFeaturePendingGate";
import type { Attention } from "@/lib/sidebar-attention";
import { cn } from "@/lib/utils";
import type { PendingKind } from "@/types/agent";

type AttentionTone = Exclude<Attention["state"], "waiting"> | PendingKind;

/** The color of each state, the one its glyph has on the row. */
const TONE: Record<AttentionTone, string> = {
  permission: "[--tone:var(--row-tone-waiting)]",
  question: "[--tone:var(--primary)]",
  failed: "[--tone:var(--row-tone-failed)]",
  working: "[--tone:var(--row-tone-working)]",
  unread: "[--tone:var(--row-tone-unread)]",
  idle: "[--tone:var(--muted-foreground)]",
};

/** What a conversation waits for: a question, a permission. */
export function useAttentionPendingKind({ state, sourceFeatureId }: Attention): PendingKind {
  const { kind: liveKind } = useRowFeatureStatus(sourceFeatureId);
  const { gate } = useFeaturePendingGate({
    featureId: sourceFeatureId,
    enabled: state === "waiting",
  });
  // The request itself once it is read, as on the row: a plan is only known then.
  return triggerPendingKind(liveKind, gate ? effectiveGateKind(gate) : null);
}

/** Sets `--tone` to the state's color. */
export function attentionToneClass(state: Attention["state"], pendingKind: PendingKind): string {
  return TONE[state === "waiting" ? pendingKind : state];
}

/** The state's color as `--tone`, and a band washed with it unless nothing goes on. */
export function attentionBandClass(state: Attention["state"], pendingKind: PendingKind): string {
  return cn(
    attentionToneClass(state, pendingKind),
    state !== "idle" && "bg-[color-mix(in_oklab,var(--tone)_10%,transparent)]",
  );
}

/** The state's glyph on a square of `--tone`, which a parent sets: `attentionToneClass` or `attentionBandClass`. */
export function AttentionMark({
  state,
  pendingKind,
}: {
  state: Attention["state"];
  pendingKind: PendingKind;
}): ReactElement {
  return (
    <span
      aria-hidden
      className="grid size-9 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tone)_18%,transparent)]"
    >
      <AttentionGlyph state={state} pendingKind={pendingKind} />
    </span>
  );
}

/** The state's glyph alone, as large as a title beside it. */
function AttentionGlyph({
  state,
  pendingKind,
}: {
  state: Attention["state"];
  pendingKind: PendingKind;
}): ReactElement {
  if (state === "waiting") return <WaitingMark kind={pendingKind} />;
  return (
    <span className="inline-flex scale-[1.3]">
      <StatusShape state={state} />
    </span>
  );
}

function WaitingMark({ kind }: { kind: PendingKind }): ReactElement {
  const Icon = kind === "permission" ? ShieldAlertIcon : MessageCircleQuestionIcon;
  return <Icon className={cn("size-[1.125rem]", PENDING_KIND_TEXT_CLASS[kind])} />;
}
