import { useCallback, useState } from "react";
import type { PluginPageIssuesState, PluginPagePullsState } from "@cadencr/tab-sdk/api";
import { useCadencr, useStorage } from "@cadencr/tab-sdk/react";

import { asPageError } from "./errors";
import type { Repository } from "./repositories";

export type Tab = "pulls" | "issues";

/** What the lists show. Remembered, except the search. */
export type View = {
  tab: Tab;
  /** `null`: every repository. */
  repository: string | null;
  pulls: PluginPagePullsState;
  issues: PluginPageIssuesState;
  mine: boolean;
};

const FIRST: View = {
  tab: "pulls",
  repository: null,
  pulls: "open",
  issues: "open",
  mine: false,
};

export interface ViewState {
  view: View;
  loading: boolean;
  search: string;
  setSearch: (search: string) => void;
  change: (part: Partial<View>) => void;
  /** `null`: every repository. */
  repository: Repository | null;
}

export function useView(repositories: Repository[]): ViewState {
  const client = useCadencr();
  const { value, loading, set } = useStorage<View>("view", FIRST);
  const [search, setSearch] = useState("");
  const change = useCallback(
    (part: Partial<View>) => {
      set({ ...value, ...part }).catch((error: unknown) => {
        void client.ui.toast({
          title: "The filters could not be saved",
          description: asPageError(error).message,
          variant: "error",
        });
      });
    },
    [client, set, value],
  );
  // One that is gone is no filter; with only one, there is nothing to choose.
  const repository =
    repositories.find(({ url }) => url === value.repository) ??
    (repositories.length === 1 ? (repositories[0] ?? null) : null);
  return { view: value, loading, search, setSearch, change, repository };
}
