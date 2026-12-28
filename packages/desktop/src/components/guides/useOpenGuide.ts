import { useCallback, useMemo, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useListProjects } from "@/api/generated";
import { useStartConversation } from "@/hooks/useStartConversation";
import { guideById } from "@/lib/guides/guide-catalog";
import type { GuideId, GuidePlace } from "@/lib/guides/guide-types";
import { readSavedFeature } from "@/lib/saved-feature";
import { useGuideStore } from "@/stores/guide-store";

export interface OpenGuide {
  /** Goes where the guide's anchors live, then plays it, as part of `tour` if any. */
  open: (id: GuideId, tour?: readonly GuideId[]) => void;
  isPending: boolean;
}

/** Plays guides the user asks for. `onOpened`: one is about to show. */
export function useOpenGuide(onOpened?: () => void): OpenGuide {
  const navigate = useNavigate();
  const { data: projects, isLoading } = useListProjects();
  const playStarted = useRef<() => void>(undefined);
  const { start, isPending } = useStartConversation({ onStarted: () => playStarted.current?.() });
  const open = useCallback(
    (id: GuideId, tour: readonly GuideId[] = []): void => {
      const play = (): void => {
        useGuideStore.getState().play(id, "user", tour);
        onOpened?.();
      };
      const goTo = {
        agents: () => {
          void navigate({ to: "/agents" });
          play();
        },
        "new-conversation": () => {
          const lastUsed = readSavedFeature()?.projectId;
          const project = projects?.find((candidate) => candidate.id === lastUsed) ?? projects?.[0];
          // With no project there is nowhere to go: the card stands alone.
          if (!project) return play();
          const from = useGuideStore.getState().playing?.id;
          const isGoingOn = from !== undefined && tour.includes(from);
          playStarted.current = () => {
            // The user left the tour while the conversation was starting.
            if (isGoingOn && !useGuideStore.getState().playing) return;
            play();
          };
          start(project.id);
        },
      } satisfies Record<GuidePlace, () => void>;
      goTo[guideById(id).place]();
    },
    [navigate, onOpened, projects, start],
  );
  return useMemo(() => ({ open, isPending: isPending || isLoading }), [isLoading, isPending, open]);
}
