import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConversationSubject, ConversationTicket } from "@cadencr/tab-sdk";
import { useCadencr, useStorage } from "@cadencr/tab-sdk/react";

import type { Repository } from "@/lib/repositories";
import type { Act } from "@/lib/useAct";
import { conversationsKey } from "./conversations";

const NO_LINKS: Record<string, number> = {};

export interface Start {
  /** Where the conversation opens: several projects can be one repository. */
  projectId: number | null;
  chooseProject: (id: number) => void;
  start: (
    about: Pick<ConversationSubject, "kind" | "number" | "purpose">,
    draft: string,
    ticket: ConversationTicket,
  ) => void;
  open: (featureId: number) => void;
}

/** Opens conversations about a repository. Cadencr shows a composer: nothing is sent from here. */
export function useStart(repository: Repository, act: Act): Start {
  const client = useCadencr();
  const queries = useQueryClient();
  const { value: links, set } = useStorage<Record<string, number>>("project-links", NO_LINKS);
  const { run } = act;
  const { projects, url } = repository;
  const chosen = projects.find(({ id }) => id === links[url]) ?? projects[0];
  const projectId = chosen?.id ?? null;
  const chooseProject = useCallback(
    (id: number) =>
      void run("project", "The project could not be remembered", () =>
        set({ ...links, [url]: id }),
      ),
    [links, run, set, url],
  );
  const start = useCallback<Start["start"]>(
    (about, draft, ticket) => {
      if (projectId === null) return;
      void run("start", "The conversation could not be prepared", async () => {
        await client.conversations.prepare({
          projectId,
          draft,
          ticket,
          about: { ...about, repository: url },
        });
        void queries.invalidateQueries({ queryKey: conversationsKey(url) });
      });
    },
    [client, projectId, queries, run, url],
  );
  const open = useCallback(
    (featureId: number) =>
      void run(`open ${featureId}`, "The conversation could not be opened", () =>
        client.conversations.open(featureId),
      ),
    [client, run],
  );
  return { projectId, chooseProject, start, open };
}
