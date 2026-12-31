import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getListFeaturesQueryOptions, useListProjects, type Project } from "@/api/generated";
import { SETTINGS_ANCHORS } from "@/components/settings/settings-anchor-ids";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { useStartConversation } from "@/hooks/useStartConversation";
import { toastError } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { guideById } from "@/lib/guides/guide-catalog";
import type { GuideId, GuidePlace } from "@/lib/guides/guide-types";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isRestorableFeature, readSavedFeature, type SavedFeature } from "@/lib/saved-feature";
import { isKnownProvisional } from "@/lib/provisional/queries";
import { openSettingsSection } from "@/lib/settings-navigation";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import type { TabKind } from "@/stores/feature-layout-schema";
import { activateFeatureTab, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { useGuideStore } from "@/stores/guide-store";
import { useWsSessionStore } from "@/stores/ws-session-store";

export interface OpenGuide {
  /** Goes where the guide's anchors live, then plays it, as part of `tour` if any. */
  open: (id: GuideId, tour?: readonly GuideId[]) => void;
  isPending: boolean;
}

/**
 * The last conversation opened on this device, when the home page would still
 * open it. One not started has no tabs to show: another of its project then.
 */
async function lastConversation(
  queryClient: QueryClient,
  projects: readonly Project[],
): Promise<SavedFeature | null> {
  const saved = readSavedFeature();
  if (!saved || !projects.some(({ id }) => id === saved.projectId)) return null;
  const features = await queryClient.fetchQuery(
    getListFeaturesQueryOptions({ project_id: saved.projectId, include_archived: false }),
  );
  const last = features.find(({ id }) => id === saved.featureId);
  if (last) return isRestorableFeature(last) ? saved : null;
  if (!isKnownProvisional(queryClient, saved.featureId)) return null;
  const started = features.find(isRestorableFeature);
  return started ? { projectId: saved.projectId, featureId: started.id } : null;
}

/** Plays guides the user asks for. `onOpened`: one is about to show. */
export function useOpenGuide(onOpened?: () => void): OpenGuide {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isLookingUp, setIsLookingUp] = useState(false);
  const { data: projects, isLoading } = useListProjects();
  const { setCollapsed } = useSidebarCollapsed();
  const playStarted = useRef<(featureId: number) => void>(undefined);
  const { start, isPending } = useStartConversation({
    onStarted: (featureId) => playStarted.current?.(featureId),
  });
  const open = useCallback(
    (id: GuideId, tour: readonly GuideId[] = []): void => {
      const guide = guideById(id);
      const from = useGuideStore.getState().playing?.id;
      const isGoingOn = from !== undefined && tour.includes(from);
      /** The user left the tour while its next guide was getting ready. */
      const hasLeft = (): boolean => isGoingOn && useGuideStore.getState().playing?.id !== from;
      const fail = (error: unknown): void => {
        toastError(error, t("guides.openError", "Could not open the guide"));
      };
      const play = (): void => {
        useGuideStore.getState().play(id, "user", tour);
        onOpened?.();
      };
      const startNew = (): void => {
        const lastUsed = readSavedFeature()?.projectId;
        const project = projects?.find((candidate) => candidate.id === lastUsed) ?? projects?.[0];
        // With no project there is nowhere to go: the card stands alone.
        if (!project) return play();
        playStarted.current = (featureId) => {
          if (hasLeft()) return;
          if (guide.draft) {
            const sessionId = wsSessionIdFromFeature(featureId);
            useWsSessionStore.getState().prefillComposer(sessionId, guide.draft);
          }
          play();
        };
        start(project.id);
      };
      const openLast = (focusTab: TabKind): void => {
        setIsLookingUp(true);
        lastConversation(queryClient, projects ?? [])
          .then((last) => {
            if (hasLeft()) return;
            if (!last) return startNew();
            navigateToConversation(navigate, last.projectId, last.featureId, { focusTab });
            // Already there, the same request again would not bring its tab back.
            if (last.featureId in useFeatureLayoutStore.getState().features) {
              activateFeatureTab(last.featureId, focusTab);
            }
            play();
          })
          .catch(fail)
          .finally(() => setIsLookingUp(false));
      };
      const openSettings = (section: string): void => {
        openSettingsSection(section).catch(fail);
        play();
      };
      const goTo = {
        sidebar: () => {
          setCollapsed(false);
          play();
        },
        agents: () => {
          void navigate({ to: "/agents" });
          play();
        },
        "new-conversation": startNew,
        conversation: () => openLast("agent"),
        git: () => openLast("git"),
        browser: () => openLast("browser"),
        machines: () => openSettings(SETTINGS_ANCHORS.pairedMachines),
        devices: () => openSettings(SETTINGS_ANCHORS.machineDevices),
      } satisfies Record<GuidePlace, () => void>;
      goTo[guide.place]();
    },
    [navigate, onOpened, projects, queryClient, setCollapsed, start, t],
  );
  const isBusy = isPending || isLoading || isLookingUp;
  return useMemo(() => ({ open, isPending: isBusy }), [isBusy, open]);
}
