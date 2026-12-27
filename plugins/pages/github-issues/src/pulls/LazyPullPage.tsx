import { lazy, Suspense, type ReactElement } from "react";

import { DetailBar } from "@/ui/DetailBar";
import { DetailSkeleton } from "@/ui/DetailSkeleton";
import type { PullPageProps } from "./PullPage";

/** Apart from the lists: it carries the diff and the colors of forty languages. */
export const loadPullPage = () => import("./PullPage");
const Page = lazy(async () => ({ default: (await loadPullPage()).PullPage }));

export function PullPage(props: PullPageProps): ReactElement {
  const { repository, pull } = props.item;
  return (
    <Suspense
      fallback={
        <div className="flex h-full flex-col">
          <DetailBar
            neighbors={props.neighbors}
            place={`${repository.name} #${pull.number}`}
            url={pull.url}
          />
          <DetailSkeleton title={pull.title} />
        </div>
      }
    >
      <Page {...props} />
    </Suspense>
  );
}
