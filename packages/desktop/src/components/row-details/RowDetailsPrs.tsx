import type { ReactElement } from "react";
import { GitPullRequestIcon } from "lucide-react";
import type { PrStatusSnapshot } from "@/api/generated";
import {
  PR_ICON_STYLE,
  prIndicatorTone,
  prStatusFacts,
  TONE_TEXT,
} from "@/components/PrStatusIndicators";
import { useUiTranslation } from "@/lib/i18n/ui";
import { otherOpenPrs, snapshotError, threadPrs, type ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import { Fact } from "./Fact";

/** The pull requests the row's chip counts, each with its title and what stands between it and its merge. */
export function RowDetailsPrs({
  snapshot,
  onOpen,
}: {
  snapshot: PrStatusSnapshot | undefined;
  onOpen?: (prNumber: number | null) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const prs = threadPrs(snapshot);
  const [primary] = prs;
  const error = snapshotError(snapshot);
  return (
    <>
      {(primary ? [primary, ...otherOpenPrs(prs, primary)] : []).map((entry) => (
        <PrFact key={entry.pr.number} entry={entry} onOpen={onOpen} />
      ))}
      {error && (
        <Fact
          icon={<GitPullRequestIcon />}
          iconClassName={PR_ICON_STYLE.danger}
          className="text-destructive"
        >
          {t("sidebar.pr.forgeStatusError", "Forge status error: {{error}}", { error })}
        </Fact>
      )}
    </>
  );
}

function PrFact({
  entry,
  onOpen,
}: {
  entry: ThreadPr;
  onOpen?: (prNumber: number | null) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { pr, ci, branch, isCurrent } = entry;
  const tone = prIndicatorTone(entry);
  const facts = prStatusFacts(entry);
  const failing = ci?.checks.filter((check) => check.state === "failing") ?? [];
  const name = (
    <>
      <span className={cn("font-mono font-semibold tabular-nums", TONE_TEXT[tone])}>
        #{pr.number}
      </span>{" "}
      {pr.title}
    </>
  );
  return (
    <Fact
      icon={<GitPullRequestIcon />}
      iconClassName={PR_ICON_STYLE[tone]}
      className="flex flex-col gap-0.5"
    >
      {onOpen ? (
        <button
          type="button"
          aria-label={t(
            "sidebar.pr.openInGit",
            "Open {{kind}} #{{number}} in the Git tab. {{status}}",
            {
              kind: pr.pr_label,
              number: pr.number,
              status: facts.map((fact) => fact.label).join(" · "),
            },
          )}
          className={cn(
            "rounded-sm text-left text-foreground outline-none hover:underline phone:hit-area",
            "focus-visible:ring-1 focus-visible:ring-ring",
          )}
          onClick={() => onOpen(isCurrent ? null : pr.number)}
        >
          {name}
        </button>
      ) : (
        <p className="text-foreground">{name}</p>
      )}
      {!isCurrent && <p className="font-mono text-[11px] text-muted-foreground">{branch}</p>}
      <p className="flex flex-wrap gap-x-2 text-[11px] font-medium">
        {facts.map((fact) => (
          <span key={fact.label} className={TONE_TEXT[fact.tone]}>
            {fact.label}
          </span>
        ))}
      </p>
      {failing.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {failing.map((check) => check.name).join(", ")}
        </p>
      )}
    </Fact>
  );
}
