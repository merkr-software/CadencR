import type { ReactElement } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { useConversations } from "@/agents/conversations";
import { IssuePage } from "@/issues/IssuePage";
import { readIssue, type ListedIssue } from "@/issues/queries";
import { asPageError } from "@/lib/errors";
import { useKeys } from "@/lib/keys";
import type { Reference } from "@/lib/references";
import { PullPage } from "@/pulls/LazyPullPage";
import { readPull, type ListedPull } from "@/pulls/queries";
import { DetailBar, type Neighbors } from "@/ui/DetailBar";
import { DetailSkeleton } from "@/ui/DetailSkeleton";
import { Failure } from "@/ui/Failure";

type Found = { kind: "pull"; item: ListedPull } | { kind: "issue"; item: ListedIssue };

/** A number says nothing of what it names: an issue first, then a pull request. */
async function find(client: QueryClient, reference: Reference): Promise<Found> {
  const { repository } = reference;
  try {
    return { kind: "issue", item: { repository, issue: await readIssue(client, reference) } };
  } catch (error) {
    if (asPageError(error).kind !== "not-found") throw error;
    return { kind: "pull", item: { repository, pull: await readPull(client, reference) } };
  }
}

/** What a `#12` in a text leads to. */
export function ReferencePage({
  reference,
  conversations,
  neighbors,
}: {
  reference: Reference;
  conversations: ReturnType<typeof useConversations>;
  neighbors: Neighbors;
}): ReactElement {
  const { repository, number } = reference;
  const client = useQueryClient();
  const { data, error, refetch } = useQuery({
    queryKey: ["reference", repository.url, number],
    queryFn: () => find(client, reference),
  });
  if (data?.kind === "pull")
    return (
      <PullPage
        item={data.item}
        conversations={conversations.of("pull", repository, number)}
        neighbors={neighbors}
      />
    );
  if (data?.kind === "issue")
    return (
      <IssuePage
        item={data.item}
        conversations={conversations.of("issue", repository, number)}
        neighbors={neighbors}
      />
    );
  return (
    <Looking
      reference={reference}
      neighbors={neighbors}
      error={error}
      onRetry={() => void refetch()}
    />
  );
}

function Looking({
  reference: { repository, number },
  neighbors,
  error,
  onRetry,
}: {
  reference: Reference;
  neighbors: Neighbors;
  error: Error | null;
  onRetry: () => void;
}): ReactElement {
  useKeys({ Escape: neighbors.onBack });
  return (
    <div className="flex h-full flex-col">
      <DetailBar
        neighbors={neighbors}
        place={`${repository.name} #${number}`}
        url={`${repository.url}/issues/${number}`}
      />
      {error ? (
        <Failure error={asPageError(error)} onRetry={onRetry} />
      ) : (
        <DetailSkeleton title={`#${number}`} />
      )}
    </div>
  );
}
