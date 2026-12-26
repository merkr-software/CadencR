import type { ReactElement } from "react";
import { ExternalLink } from "lucide-react";
import type { PluginComment, PluginIssueUser } from "@cadencr/tab-sdk/api";
import { Button } from "@cadencr/tab-kit";

import { ago, exactly } from "@/lib/time";
import { useOpenLink } from "@/lib/useAct";
import { Avatar } from "@/ui/Avatar";
import { Body } from "./Body";

/** Who, what they did, and when. */
export function Byline({
  author,
  did,
  at,
  url,
}: {
  author: PluginIssueUser | null | undefined;
  did?: string;
  at: string;
  url?: string | null;
}): ReactElement {
  const open = useOpenLink();
  return (
    <div className="flex min-h-6 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span className="truncate font-medium text-foreground">{author?.login ?? "Someone"}</span>
      {did && <span className="truncate">{did}</span>}
      <time dateTime={at} title={exactly(at)} className="shrink-0">
        {ago(at)}
      </time>
      {url && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Open in GitHub"
          title="Open in GitHub"
          className="opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100"
          onClick={() => open(url)}
        >
          <ExternalLink aria-hidden />
        </Button>
      )}
    </div>
  );
}

export function CommentBlock({
  comment,
  did,
  small,
}: {
  comment: PluginComment;
  did?: string;
  small?: boolean;
}): ReactElement {
  return (
    <article className="group/comment flex gap-3">
      <Avatar user={comment.author} size={small ? "md" : "lg"} />
      <div className="min-w-0 flex-1">
        <Byline author={comment.author} did={did} at={comment.created_at} url={comment.url} />
        <Body text={comment.body_markdown} className="max-w-[75ch] text-[13px]" />
      </div>
    </article>
  );
}
