import { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { MonitorIcon, RotateCw, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { retryMachine } from "@/lib/mesh/machine-registry";
import { useUiTranslation } from "@/lib/i18n/ui";
import { RemoteConversationRow } from "@/components/RemoteConversationRow";
import { PROJECT_ROW_CLASS } from "@/components/SidebarLensGroupHeader";
import { ProjectRowLabel } from "@/components/ProjectRowButton";
import { useRemoteProjectConversations, useRemoteSidebar } from "@/hooks/useRemoteSidebar";
import type {
  MachinePlaceholder,
  RemoteConversation,
  RemoteProjectGroup,
} from "@/lib/mesh/sidebar-merge";
import {
  featureMatchesSidebarFilter,
  matchesSidebarFilter,
  sidebarFilterTerms,
} from "@/lib/sidebar-filter";
import { useSidebarFilterQuery } from "@/stores/sidebar-filter-store";

const NO_LIVE_META = {};

/** The filter's terms, as the local rows read them (`sidebar-filter`). */
function useFilterTerms(): readonly string[] {
  const query = useSidebarFilterQuery();
  return useMemo(() => sidebarFilterTerms(query), [query]);
}

/** The sidebar filter's match on remote conversations, by the same rules as local rows. */
function useFilteredConversations(
  conversations: readonly RemoteConversation[],
  terms: readonly string[],
): readonly RemoteConversation[] {
  return useMemo(
    () =>
      terms.length === 0
        ? conversations
        : conversations.filter((conversation) =>
            featureMatchesSidebarFilter(terms, conversation.feature, NO_LIVE_META, undefined),
          ),
    [conversations, terms],
  );
}

/** The other machines' conversations in one of this machine's projects, under its own. */
export const RemoteProjectRows = memo(function RemoteProjectRows({
  projectId,
}: {
  projectId: number;
}): ReactElement | null {
  const conversations = useFilteredConversations(
    useRemoteProjectConversations(projectId),
    useFilterTerms(),
  );
  if (conversations.length === 0) return null;
  return (
    <div data-remote-project-rows className="flex flex-col gap-0.5">
      {conversations.map((conversation) => (
        <RemoteConversationRow key={conversation.uuid} conversation={conversation} variant="tree" />
      ))}
    </div>
  );
});

/**
 * Below this machine's projects: the projects only other machines have, one
 * entry per git remote with each machine's rows, and a placeholder for each
 * machine that answers nothing and left nothing cached.
 */
export function SidebarRemoteProjects(): ReactElement | null {
  const { remoteOnlyProjects, placeholders } = useRemoteSidebar();
  if (remoteOnlyProjects.length === 0 && placeholders.length === 0) return null;
  return (
    <>
      {remoteOnlyProjects.map((group) => (
        <RemoteProjectEntry key={group.key} group={group} />
      ))}
      {placeholders.map((placeholder) => (
        <MachinePlaceholderRow key={placeholder.nodeId} placeholder={placeholder} />
      ))}
    </>
  );
}

const RemoteProjectEntry = memo(function RemoteProjectEntry({
  group,
}: {
  group: RemoteProjectGroup;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const [expanded, setExpanded] = useState(true);
  const toggle = useCallback(() => setExpanded((open) => !open), []);
  const terms = useFilterTerms();
  const conversations = useFilteredConversations(group.conversations, terms);
  const nameMatches = matchesSidebarFilter(terms, [group.name]);
  if (!nameMatches && conversations.length === 0) return null;
  const machines = group.machineNames.join(", ");
  return (
    <div data-remote-project={group.key}>
      <button
        type="button"
        className={PROJECT_ROW_CLASS}
        onClick={toggle}
        aria-expanded={expanded}
        title={t("sidebar.remoteProject.onMachines", "On {{machines}}", { machines })}
      >
        <ProjectRowLabel projectId={group.projectId} name={group.name} expanded={expanded} />
        <span className="ml-auto inline-flex min-w-0 shrink items-center gap-1 text-[10.5px] font-normal text-muted-foreground">
          <MonitorIcon className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{machines}</span>
        </span>
      </button>
      {expanded && (
        <div className="sidebar-project-children flex flex-col gap-0.5">
          {(nameMatches ? group.conversations : conversations).map((conversation) => (
            <RemoteConversationRow
              key={conversation.uuid}
              conversation={conversation}
              variant="tree"
            />
          ))}
        </div>
      )}
    </div>
  );
});

/**
 * A machine that does not answer and whose conversations this device never
 * saw. In a browser that has not accepted its certificate yet, the row says so
 * and offers to open the machine and to try again.
 */
function MachinePlaceholderRow({ placeholder }: { placeholder: MachinePlaceholder }): ReactElement {
  const { t } = useUiTranslation();
  const { certificateUrl } = placeholder;
  if (certificateUrl === null) {
    const machine = placeholder.name;
    return (
      <div
        data-machine-placeholder={placeholder.nodeId}
        className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground opacity-60"
      >
        <MonitorIcon className="size-3.5 shrink-0" aria-hidden />
        {placeholder.connection === "revoked" ? (
          <span className="min-w-0 truncate">
            {t("mesh.conversation.revoked", "{{machine}} no longer accepts this device", {
              machine,
            })}
          </span>
        ) : placeholder.connection === "error" ? (
          <span className="min-w-0 truncate">
            {t("mesh.conversation.error", "{{machine}} could not be reached", { machine })}
          </span>
        ) : (
          <>
            <span className="min-w-0 truncate">{machine}</span>
            <span className="shrink-0">{t("sidebar.machine.offlineShort", "Offline")}</span>
          </>
        )}
      </div>
    );
  }
  return (
    <div
      data-machine-placeholder={placeholder.nodeId}
      data-certificate-untrusted
      className="flex min-w-0 flex-col gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">
          {t("mesh.conversation.certificate", "Accept {{machine}}'s certificate", {
            machine: placeholder.name,
          })}
        </span>
      </span>
      <span className="flex items-center gap-1 pl-5">
        <Button variant="ghost" size="xs" asChild>
          <a href={certificateUrl} target="_blank" rel="noopener noreferrer">
            {t("mesh.conversation.openMachine", "Open {{machine}}", {
              machine: placeholder.name,
            })}
          </a>
        </Button>
        <Button variant="ghost" size="xs" onClick={() => retryMachine(placeholder.nodeId)}>
          <RotateCw className="size-3" aria-hidden />
          {t("mesh.conversation.retry", "Try again")}
        </Button>
      </span>
    </div>
  );
}
