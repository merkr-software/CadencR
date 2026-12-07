import { useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, useEffect, useMemo, type ReactElement } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  FeatureStatus,
  useListProjects,
  useListFeatures,
  type Feature,
  type Project,
} from "../api/generated";
import { CenteredMessage, PhoneHomeFrame } from "@/components/PhoneHomeChrome";
import { useStageLanding } from "@/components/app-stage/stage-landing";
import { NewConversation } from "@/components/phone-inbox/PhoneInboxNewConversation";
import { PhoneInbox } from "@/components/phone-inbox/PhoneInbox";
import { useIsMobile } from "@/hooks/useIsMobile";
import { navigateToConversation } from "@/lib/conversation-route";
import { readSavedFeature } from "@/lib/saved-feature";

export const Route = createFileRoute("/")({
  component: HomePage,
  validateSearch: (search: Record<string, unknown>): { projectId?: number } => {
    const result: { projectId?: number } = {};
    if (search.projectId) result.projectId = Number(search.projectId);
    return result;
  },
});

function isRestorableFeature(feature: Feature): boolean {
  return feature.status !== FeatureStatus.archived;
}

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
          action={
            <NewConversation projects={targetProject ? [targetProject] : []} variant="button" />
          }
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
        detail={
          phone
            ? t("home.noProjects.hintPhone", "Open the menu and use its + button to add a project")
            : t("home.noProjects.hint", "Use the + button in the sidebar to add a project")
        }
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
 * `#/`. The desktop layout opens the conversation last opened on this device
 * (else the project's first); the phone layout shows the "Agents" inbox
 * instead, unless a project is asked for (`?projectId=`), which opens as on
 * desktop. A link to a conversation opens it in either layout.
 */
function HomePage(): ReactElement {
  const isMobile = useIsMobile();
  const { projectId: searchProjectId } = Route.useSearch();
  if (isMobile && searchProjectId == null) {
    return <PhoneInbox />;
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
    openConversation,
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
