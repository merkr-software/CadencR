import type { ReactElement } from "react";
import { Bot, CircleAlert, Lightbulb, LoaderCircle, OctagonAlert } from "lucide-react";
import type { PullFinding, PullFindingSeverity } from "@cadencr/tab-sdk/api";
import { Button, cn } from "@cadencr/tab-kit";

import { Body } from "@/discussion/Body";
import { shortSha } from "@/lib/text";
import { useReviewTools } from "./context";
import { linesOf } from "./draft";
import type { PlacedFinding } from "./usePlacedFindings";

export const SEVERITIES: Record<
  PullFindingSeverity,
  { name: string; icon: typeof CircleAlert; className: string; rank: number }
> = {
  must_fix: { name: "Must fix", icon: OctagonAlert, className: "text-destructive", rank: 0 },
  should_fix: { name: "Should fix", icon: CircleAlert, className: "text-acc-orange", rank: 1 },
  suggestion: { name: "Suggestion", icon: Lightbulb, className: "text-acc-cyan", rank: 2 },
};

/** The comment a finding becomes: the user can still rewrite it before sending. */
export const commentOf = ({ title, body }: PullFinding): string =>
  body.trim() ? `**${title}**\n\n${body}` : title;

/** Something an agent found. Only the user sees it, until they take it into their review. */
export function Finding({
  finding,
  place,
}: {
  finding: PlacedFinding;
  /** Say which lines: it is not drawn on them. */
  place?: boolean;
}): ReactElement {
  const { store, decide, busy, headSha } = useReviewTools();
  const { icon: Icon, name, className } = SEVERITIES[finding.severity];
  const { line, text } = finding;
  const startLine = finding.start_line ?? null;
  const lost = text === null;
  const older = lost && finding.head_sha !== headSha;
  const take = async (): Promise<void> => {
    if (!(await decide(finding, "taken"))) return;
    const { path, side } = finding;
    store.put(
      {
        id: crypto.randomUUID(),
        path,
        side,
        line,
        startLine,
        body: commentOf(finding),
        text,
        headSha: lost ? finding.head_sha : headSha,
        lost,
      },
      headSha,
    );
  };
  return (
    <section
      data-finding={finding.id}
      aria-label={`${name}: ${finding.title}`}
      className="flex scroll-m-28 flex-col gap-2 rounded-lg border border-border bg-card p-3 font-sans"
    >
      <div className="flex items-center gap-1.5 text-xs">
        <Icon aria-hidden className={cn("size-3.5", className)} />
        <span className={cn("font-medium", className)}>{name}</span>
        <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
          <Bot aria-hidden className="size-3.5" />
          {place
            ? `Agent, ${linesOf({ line, startLine })}${older ? ` at ${shortSha(finding.head_sha)}` : ""}`
            : "Agent, only you see this"}
        </span>
      </div>
      <p className="text-[13px] leading-snug font-medium text-balance">{finding.title}</p>
      {finding.body.trim() && (
        <Body text={finding.body} className="max-w-[75ch] text-[13px] text-muted-foreground" />
      )}
      <div className="flex gap-2">
        <Button size="xs" disabled={busy !== null || finding.settling} onClick={() => void take()}>
          {busy === `taken ${finding.id}` && (
            <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
          )}
          Add to my review
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void decide(finding, "dismissed")}
        >
          Dismiss
        </Button>
      </div>
    </section>
  );
}
