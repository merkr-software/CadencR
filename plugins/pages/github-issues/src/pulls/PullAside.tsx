import { useState, type ReactElement } from "react";
import { ExternalLink } from "lucide-react";
import type {
  CiCheck,
  ForgeConversation,
  PluginPullCommit,
  PluginPullDetail,
  ReviewerDecision,
} from "@cadencr/tab-sdk/api";
import { Button, Skeleton, cn } from "@cadencr/tab-kit";

import { AgentPanel } from "@/agents/AgentPanel";
import { asPageError } from "@/lib/errors";
import { count, shortSha } from "@/lib/text";
import { ago } from "@/lib/time";
import { useOpenLink } from "@/lib/useAct";
import { Block } from "@/ui/aside";
import { Avatar } from "@/ui/Avatar";
import { FailureLine } from "@/ui/Failure";
import { ChecksMark, Label } from "@/ui/marks";
import { MergeBox, type MergeBoxProps } from "./MergeBox";
import { isOpen, landable } from "./status";
import { useMergeStatus, type PullRef } from "./queries";
import type { PullActions } from "./usePullActions";

const DECISIONS: Record<ReviewerDecision, { text: string; className: string }> = {
  approved: { text: "Approved", className: "text-acc-green" },
  changes_requested: { text: "Asked for changes", className: "text-acc-orange" },
  commented: { text: "Commented", className: "text-muted-foreground" },
  pending: { text: "Waiting", className: "text-muted-foreground" },
};

export interface NextStepProps {
  pull: PullRef;
  detail: PluginPullDetail;
  conversations: ForgeConversation[];
  busy: MergeBoxProps["busy"];
  actions: Pick<PullActions, "merge" | "cancelMerge">;
  onOpenConversation: (featureId: number) => void;
  onReadFindings: () => void;
}

/** Whether anything is left to do or to follow. */
export const hasNextStep = (
  detail: PluginPullDetail,
  conversations: ForgeConversation[],
): boolean => isOpen(detail) || conversations.length > 0;

/** Whether it can land, and what agents do about it. */
export function NextStep(props: NextStepProps): ReactElement {
  const { pull, detail, conversations } = props;
  const open = isOpen(detail);
  const merge = useMergeStatus(pull, open);
  return (
    <>
      {open && (
        <Block title="Merging">
          {merge.data ? (
            <MergeBox
              key={merge.data.head_sha}
              status={merge.data}
              next={landable(props.detail)}
              busy={props.busy}
              onMerge={props.actions.merge}
              onCancel={() => void props.actions.cancelMerge()}
            />
          ) : merge.error ? (
            <FailureLine error={asPageError(merge.error)} onRetry={() => void merge.refetch()} />
          ) : (
            <div role="status" aria-label="Loading whether it can be merged">
              <Skeleton className="h-5 w-40" />
            </div>
          )}
        </Block>
      )}
      {conversations.length > 0 && (
        <Block title="Agents">
          <AgentPanel
            conversations={conversations}
            onOpen={props.onOpenConversation}
            onRead={props.onReadFindings}
          />
        </Block>
      )}
    </>
  );
}

/** Who and what is around it. */
export function PullFacts({ detail }: { detail: PluginPullDetail }): ReactElement {
  return (
    <>
      <Block title="Reviewers">
        {detail.reviewers.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nobody yet</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {detail.reviewers.map(({ user, decision }) => (
              <li key={user.login} className="flex items-center gap-2 text-[13px]">
                <Avatar user={user} size="sm" />
                <span className="min-w-0 flex-1 truncate">{user.login}</span>
                <span className={cn("text-xs", DECISIONS[decision].className)}>
                  {DECISIONS[decision].text}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Block>
      {detail.check_runs.length > 0 && <Checks checks={detail.check_runs} />}
      {detail.labels.length > 0 && (
        <Block title="Labels">
          <div className="flex flex-wrap gap-1.5">
            {detail.labels.map((label) => (
              <Label key={label.name} label={label} />
            ))}
          </div>
        </Block>
      )}
      <Commits commits={detail.commits} total={detail.commit_count} />
    </>
  );
}

const RANKS = { failing: 0, running: 1, none: 2, passing: 3 } as const;
const SHOWN = 6;

/** The ones that need attention first. */
function Checks({ checks }: { checks: CiCheck[] }): ReactElement {
  const openLink = useOpenLink();
  const [all, setAll] = useState(false);
  const sorted = [...checks].sort((a, b) => RANKS[a.state] - RANKS[b.state]);
  const shown = all ? sorted : sorted.slice(0, SHOWN);
  return (
    <Block title="Checks">
      <ul className="flex flex-col gap-1.5">
        {shown.map(({ name, state, url }, index) => (
          <li
            key={`${name} ${index}`}
            className="group/check flex h-6 items-center gap-2 text-[13px]"
          >
            <ChecksMark state={state} />
            <span className="min-w-0 flex-1 truncate" title={name}>
              {name}
            </span>
            {url && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Open the details of ${name}`}
                title="Open the details"
                className="opacity-0 group-hover/check:opacity-100 focus-visible:opacity-100"
                onClick={() => openLink(url)}
              >
                <ExternalLink aria-hidden />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <More hidden={sorted.length - shown.length} onShow={() => setAll(true)} />
    </Block>
  );
}

function Commits({ commits, total }: { commits: PluginPullCommit[]; total: number }): ReactElement {
  const [all, setAll] = useState(false);
  const latest = [...commits].reverse();
  const shown = all ? latest : latest.slice(0, SHOWN);
  return (
    <Block title={count(total, "commit")}>
      <ul className="flex flex-col gap-2">
        {shown.map(({ sha, title, committed_at }) => (
          <li key={sha} className="flex flex-col text-[13px]">
            <span className="truncate" title={title}>
              {title}
            </span>
            <span className="text-xs text-muted-foreground">
              <code className="font-mono text-[11px]">{shortSha(sha)}</code> {ago(committed_at)}
            </span>
          </li>
        ))}
      </ul>
      <More hidden={latest.length - shown.length} onShow={() => setAll(true)} />
    </Block>
  );
}

function More({ hidden, onShow }: { hidden: number; onShow: () => void }): ReactElement | null {
  if (hidden === 0) return null;
  return (
    <Button size="xs" variant="ghost" className="self-start text-muted-foreground" onClick={onShow}>
      Show {hidden} more
    </Button>
  );
}
