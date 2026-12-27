import type { ReactElement } from "react";
import { MonitorIcon } from "lucide-react";
import { SidebarCollapsedChrome } from "@/components/SidebarCollapsedChrome";
import { useMachinePlacementTitle } from "@/components/launch-machine/useMachinePlacementTitle";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { useIsMobile } from "@/hooks/useIsMobile";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isMachineReachable } from "@/lib/mesh/machine-state";
import { useRemoteWorkspace } from "@/lib/mesh/remote-workspace";
import { cn } from "@/lib/utils";
import { useMachineRegistryStore, type RegistryMachine } from "@/stores/machine-registry-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { remoteConversationState } from "./remote-conversation-state";
import { RemoteConversationSession } from "./RemoteConversationSession";
import { RemoteMachineState } from "./RemoteMachineState";
import { RemoteHeaderControls } from "./RemoteUnavailableControl";
import { RemoteUnavailableShortcuts } from "./RemoteUnavailableShortcuts";
import { SelfConversationRedirect } from "./SelfConversationRedirect";
import { RemotePhoneTabBar, RemoteWorkspaceTabStrip } from "./RemoteWorkspaceTabs";
import { useRemoteConversationTarget } from "./useRemoteConversationTarget";

function RemoteConversationHeader({
  title,
  machine,
  featureId,
  machineName,
  phone,
}: {
  title: string | null;
  machine: RegistryMachine | undefined;
  featureId: number | undefined;
  /** As the greyed entries name it (`useRemoteWorkspace`). */
  machineName: string | null;
  /** The phone layout has no room for the header's greyed controls. */
  phone: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { collapsed: sidebarCollapsed, setCollapsed: setSidebarCollapsed } = useSidebarCollapsed();
  const reachable = machine ? isMachineReachable(machine.connection) : false;
  const placementTitle = useMachinePlacementTitle(
    machine?.nodeId ?? "",
    featureId,
    machine?.name,
    reachable,
  );
  return (
    <header
      data-feature-header
      data-window-control-safe
      className={cn(
        "titlebar-drag flex shrink-0 items-center gap-3 border-b border-border px-4",
        // On desktop, the height of a local conversation's header (`FeatureTopBar`).
        phone ? "min-h-12" : HAS_MAC_WINDOW_CONTROLS ? "h-18" : "h-16",
      )}
    >
      {/* Phone: the drawer's menu button; desktop: room for the window controls. */}
      <SidebarCollapsedChrome
        visible={sidebarCollapsed}
        onExpand={() => setSidebarCollapsed(false)}
      />
      <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
        {title ?? t("mesh.conversation.untitled", "Conversation")}
      </h1>
      {machine ? (
        <span
          data-machine-id={machine.nodeId}
          data-machine-offline={reachable ? undefined : ""}
          title={placementTitle}
          className={cn(
            "flex max-w-[40%] shrink-0 items-center gap-1.5 text-xs text-muted-foreground",
            !reachable && "opacity-55",
          )}
        >
          <MonitorIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{machine.name}</span>
          {reachable ? null : (
            <span className="shrink-0">· {t("sidebar.machine.offlineShort", "Offline")}</span>
          )}
        </span>
      ) : null}
      {phone ? null : <RemoteHeaderControls machineName={machineName} />}
    </header>
  );
}

/**
 * A conversation of a machine of the mesh, by machine and uuid
 * (`/machines/$machineId/conversations/$conversationUuid`). One of this
 * machine's (a link from another machine's transcript) opens in its local route.
 */
export function RemoteConversationView({
  nodeId,
  uuid,
}: {
  nodeId: string;
  uuid: string;
}): ReactElement {
  const isSelf = useMachineRegistryStore((state) => state.selfId === nodeId);
  return isSelf ? (
    <SelfConversationRedirect uuid={uuid} />
  ) : (
    <PeerConversationView nodeId={nodeId} uuid={uuid} />
  );
}

/**
 * A conversation running on another machine of the mesh, opened from the
 * merged sidebar: read through that machine's client and socket, never this machine's.
 */
function PeerConversationView({ nodeId, uuid }: { nodeId: string; uuid: string }): ReactElement {
  const target = useRemoteConversationTarget(nodeId, uuid);
  const bundleProblem = useMachineRegistryStore((state) => state.bundleProblem);
  const featureId = target.feature?.id;
  const sessionHeld = useWsSessionStore((state) =>
    featureId === undefined ? false : remoteSessionId(nodeId, featureId) in state.sessions,
  );
  const state = remoteConversationState(target, bundleProblem, sessionHeld);
  const phone = useIsMobile();
  // The machine's name as every greyed entry reads it (`useRemoteWorkspace`).
  const machineName = useRemoteWorkspace()?.machineName ?? null;
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-remote-conversation-view={nodeId}
    >
      <RemoteConversationHeader
        title={target.feature?.title ?? null}
        machine={target.machine}
        featureId={featureId}
        machineName={machineName}
        phone={phone}
      />
      {phone ? null : <RemoteWorkspaceTabStrip machineName={machineName} />}
      <RemoteUnavailableShortcuts machineName={machineName} />
      {state.kind === "ready" ? (
        <RemoteConversationSession
          // One instance per conversation: switching to another one never
          // hands it this one's composer, refs or in-flight first prompt.
          key={`${nodeId}:${state.feature.id}`}
          nodeId={nodeId}
          machineName={state.machine.name}
          featureId={state.feature.id}
          projectId={state.feature.project_id}
          uuid={uuid}
          projectPath={state.projectPath}
          reachable={isMachineReachable(state.machine.connection)}
        />
      ) : (
        <RemoteMachineState state={state} />
      )}
      {phone ? <RemotePhoneTabBar machineName={machineName} /> : null}
    </div>
  );
}
