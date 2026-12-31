import { useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  useListFeatureDrafts,
  useListFeatures,
  useListProjects,
  type Project,
} from "../api/generated";
import { CenteredMessage, PhoneHomeFrame } from "@/components/PhoneHomeChrome";
import { useStageLanding } from "@/components/app-stage/stage-landing";
import { AddFirstProjectButton, NewConversationButton } from "@/components/NewConversationButton";
import { PhoneListHome } from "@/components/PhoneListHome";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { useDockedSidebar } from "@/hooks/useDockedSidebar";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useIsHomeRoute, useRouteProjectId } from "@/hooks/useRouteFeatureIds";
import { navigateToConversation } from "@/lib/conversation-route";
import { isRestorableFeature, readSavedFeature } from "@/lib/saved-feature";

export const Route = createFileRoute("/")({
  component: HomePage,
  validateSearch: (search: Record<string, unknown>): { projectId?: number } => {
    const result: { projectId?: number } = {};
    if (search.projectId) result.projectId = Number(search.projectId);
    return result;
  },
});

interface HomePageStatusProps {
  activeFeatureCount: number;
  featuresLoaded: boolean;
  projectsLoaded: boolean;
  startupError: unknown;
  targetProjectId: number | null;
  /** The target project, once loaded: a phone offers New conversation in it. */
  targetProject: Project | undefined;
  /** The phone layout: the sidebar's "+" is behind the menu, so offer the action here. */
  phone: boolean;
}

type HomePageStatusKind = "emptyProject" | "noProjects" | "error" | "loading";

function homePageStatusKind({
  activeFeatureCount,
  featuresLoaded,
  projectsLoaded,
  startupError,
  targetProjectId,
}: HomePageStatusProps): HomePageStatusKind {
  if (projectsLoaded && targetProjectId != null && featuresLoaded && activeFeatureCount === 0) {
    return "emptyProject";
  }
  if (projectsLoaded && targetProjectId == null) return "noProjects";
  return startupError ? "error" : "loading";
}

function HomePageStatus(props: HomePageStatusProps): ReactElement {
  const { startupError, targetProject, phone } = props;
  const { t } = useUiTranslation();
  const kind = homePageStatusKind(props);
  // Anything but the loading message is a page of its own: no conversation
  // opens, so the app opened here (the next page fades in).
  useStageLanding(kind !== "loading");
  if (kind === "emptyProject") {
    if (phone) {
      return (
        <CenteredMessage
          title={t("home.emptyProject.phoneTitle", "No conversations in this project yet")}
          action={targetProject && <NewConversationButton projectId={targetProject.id} />}
        />
      );
    }
    return (
      <CenteredMessage
        title={t("home.emptyProject.title", "No features in this project yet")}
        detail={t(
          "home.emptyProject.hint",
          "Use the + button in the sidebar to create a new feature",
        )}
      />
    );
  }
  if (kind === "noProjects") {
    return (
      <CenteredMessage
        title={t("home.noProjects.title", "No projects yet")}
        detail={t(
          "home.noProjects.start",
          "Add one, and a new conversation opens in it. Nothing can be sent before that.",
        )}
        action={<AddFirstProjectButton />}
      />
    );
  }
  if (kind === "error") {
    return (
      <CenteredMessage
        title={t("home.load.title", "Failed to load workspace")}
        detail={
          startupError instanceof Error && startupError.message
            ? startupError.message
            : t("home.load.detail", "Failed to load workspace data.")
        }
        tone="error"
      />
    );
  }
  return <CenteredMessage title={t("home.loading", "Loading...")} />;
}

/**
 * `#/`. The desktop layout, and a phone whose sidebar is docked, open the
 * conversation last opened on this device (else the project's first). On a
 * phone the page is the list: `#/` opens the drawer (`MobileDrawerRouteSync`)
 * and nothing under it, so no conversation is read before one is picked;
 * closing the drawer without a pick goes back to the last conversation. A
 * project asked for (`?projectId=`) opens in every layout.
 */
function HomePage(): ReactElement {
  const isMobile = useIsMobile();
  const docked = useDockedSidebar();
  const { collapsed } = useSidebarCollapsed();
  const { projectId: searchProjectId } = Route.useSearch();
  // The page stays matched while the next one's chunk loads, but the location
  // has moved and closed the drawer: the user left, they did not close the list.
  const isHome = useIsHomeRoute();
  const routeProjectId = useRouteProjectId() ?? undefined;
  const isLeaving = !isHome || routeProjectId !== searchProjectId;
  const listOpen = isMobile && !docked && !collapsed;
  // The drawer opens one commit after the page, or after a Back before the next
  // one loaded: until it did, the user has not turned the list down.
  const [wasListShown, setListShown] = useState(listOpen || docked);
  const listShown = !isLeaving && (listOpen || docked || wasListShown);
  if (listShown !== wasListShown) setListShown(listShown);
  if (isMobile && !docked && searchProjectId == null && (listOpen || !listShown)) {
    return <PhoneListHome />;
  }
  return <RestoreConversation phone={isMobile} searchProjectId={searchProjectId} />;
}

function RestoreConversation({
  phone,
  searchProjectId,
}: {
  phone: boolean;
  searchProjectId: number | undefined;
}): ReactElement {
  const navigate = useNavigate();

  // Per-device session restore — read synchronously from localStorage.
  const lastFeature = useMemo(() => readSavedFeature(), []);

  const projectsQuery = useListProjects();
  const fallbackProjectId = projectsQuery.data?.[0]?.id ?? null;
  const targetProjectId = searchProjectId ?? lastFeature?.projectId ?? fallbackProjectId;

  const featuresQuery = useListFeatures(
    { project_id: targetProjectId ?? 0, include_archived: false },
    { query: { enabled: targetProjectId != null } },
  );
  const activeFeatures = useMemo(
    () => featuresQuery.data?.filter(isRestorableFeature) ?? [],
    [featuresQuery.data],
  );

  // The conversation left open may not have started: no project lists it then.
  const draftsQuery = useListFeatureDrafts();
  const savedDraft = searchProjectId
    ? undefined
    : draftsQuery.data?.find((draft) => draft.id === lastFeature?.featureId);

  const startupError =
    projectsQuery.error ?? (targetProjectId != null ? featuresQuery.error : null);

  // Straight to the conversation's workspace: the feature is in the list just
  // read and the project's path is known (the legacy feature page would only
  // read them again and redirect).
  const projects = projectsQuery.data;
  const openConversation = useCallback(
    (projectId: number, featureId: number) => {
      const cwd = projects?.find((project) => project.id === projectId)?.path;
      navigateToConversation(navigate, projectId, featureId, {
        cwd,
        featureKnown: true,
        replace: true,
      });
    },
    [navigate, projects],
  );

  useEffect(() => {
    const features = featuresQuery.data;
    if (!features) return;

    // Try saved feature first (unless searchProjectId overrides)
    if (lastFeature && !searchProjectId) {
      const exists = activeFeatures.some((f) => f.id === lastFeature.featureId);
      if (exists && targetProjectId === lastFeature.projectId) {
        openConversation(lastFeature.projectId, lastFeature.featureId);
        return;
      }
    }

    if (savedDraft) return openConversation(savedDraft.project_id, savedDraft.id);
    if (lastFeature && !searchProjectId && draftsQuery.isLoading) return;

    // Fallback: first feature of target project
    const firstFeatureId = activeFeatures[0]?.id ?? null;
    if (targetProjectId != null && firstFeatureId != null) {
      openConversation(targetProjectId, firstFeatureId);
    }
  }, [
    activeFeatures,
    lastFeature,
    searchProjectId,
    targetProjectId,
    featuresQuery.data,
    draftsQuery.isLoading,
    openConversation,
    savedDraft,
  ]);

  const status = (
    <HomePageStatus
      activeFeatureCount={activeFeatures.length}
      featuresLoaded={featuresQuery.isSuccess}
      projectsLoaded={projectsQuery.isSuccess}
      startupError={startupError}
      targetProjectId={targetProjectId}
      targetProject={projectsQuery.data?.find((project) => project.id === targetProjectId)}
      phone={phone}
    />
  );
  return phone ? <PhoneHomeFrame>{status}</PhoneHomeFrame> : status;
}
