import type { ReactElement } from "react";
import type { CommentThread } from "@/api/generated";
import { ForgeAvatar } from "@/components/ForgeImage";
import type { PrReviewThreads } from "@/hooks/usePrReviewThreads";
import { toPlainText } from "@/lib/markdown-export";
import { threadLocation } from "@/lib/pr-review-threads";
import { useHomeDetail } from "@/stores/home-details-store";
import { HomeError, HomeMore } from "./HomeSection";

/** Threads in sight before the rest folds. */
const FOLDED_THREADS = 2;

/** What the reviewers still wait for: who, what they said, and where. */
export function HomePrThreads({
  featureId,
  prNumber,
  reviews,
  onOpen,
}: {
  featureId: number;
  prNumber: number;
  reviews: PrReviewThreads;
  onOpen: () => void;
}): ReactElement | null {
  const [all, toggleAll] = useHomeDetail(featureId, `threads:${prNumber}`);
  const { unresolved, errorMessage } = reviews;
  if (errorMessage) return <HomeError message={errorMessage} onRetry={reviews.retry} />;
  if (unresolved.length === 0) return null;
  return (
    <>
      <ul className="-mr-2 ml-4 pt-1">
        {unresolved.slice(0, all ? unresolved.length : FOLDED_THREADS).map((thread) => (
          <ThreadRow key={thread.id} thread={thread} onOpen={onOpen} />
        ))}
      </ul>
      <HomeMore open={all} hidden={unresolved.length - FOLDED_THREADS} onToggle={toggleAll} />
    </>
  );
}

function ThreadRow({
  thread,
  onOpen,
}: {
  thread: CommentThread;
  onOpen: () => void;
}): ReactElement | null {
  const [comment] = thread.comments;
  if (!comment) return null;
  const { author } = comment;
  const said = toPlainText(comment.body_markdown).trim();
  const location = threadLocation(thread);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        title={said}
        className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring phone:h-11"
      >
        <ForgeAvatar user={author} className="size-4 text-[7px]" />
        <span className="min-w-0 flex-1 truncate text-foreground/70">
          <span className="font-medium text-foreground">
            {author.display_name ?? author.username}
          </span>{" "}
          {said.split("\n", 1)[0]}
        </span>
        {location && (
          <span
            title={location}
            className="max-w-[40%] shrink-0 truncate font-mono text-[11px] text-foreground/70"
          >
            {location.slice(location.lastIndexOf("/") + 1)}
          </span>
        )}
      </button>
    </li>
  );
}
