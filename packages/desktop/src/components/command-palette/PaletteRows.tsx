import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement } from "react";
import { ImageOff, PinIcon, UserIcon } from "lucide-react";
import { Command as CommandPrimitive } from "cmdk";
import { AgentIcon } from "@/components/AgentIcon";
import { ProjectBadge } from "@/components/ProjectBadge";
import { nextActionVerb } from "@/components/SidebarNextActionLine";
import { ConversationStatus, usePendingKind } from "@/components/ConversationStatus";
import { FileSymbolIcon } from "@/components/editor/file-icons";
import { formatCalendarDate, parseUTCDateTime } from "@/lib/date-utils";
import type { NextActionKind } from "@/lib/next-actions";
import type {
  CommandEntry,
  ConversationEntry,
  FileEntry,
  MessageEntry,
  PaletteEntry,
  ProjectEntry,
} from "@/lib/command-palette/palette-types";
import { formatSidebarRelativeTime } from "@/lib/sidebar-time";
import { cn } from "@/lib/utils";
import { HighlightedText, PaletteKeys, positionsToRanges, SnippetText } from "./PaletteText";

function relativeTime(value: string, now: number): string {
  const date = parseUTCDateTime(value);
  return Number.isNaN(date.getTime()) ? "" : formatSidebarRelativeTime(date, now);
}

/** Storage cleanup removed images and large tool outputs from the conversation. */
function CompactedMark({ compactedAt }: { compactedAt: string }): ReactElement {
  const { t, i18n } = useUiTranslation();
  const label = t(
    "palette.rows.compacted",
    "Compacted on {{date}}: images and large tool outputs removed",
    {
      date: formatCalendarDate(compactedAt, i18n.language),
    },
  );
  return (
    <span role="img" aria-label={label} title={label} className="cp-row-compacted">
      <ImageOff aria-hidden />
    </span>
  );
}

function NextActionVerb({
  featureId,
  kind,
}: {
  featureId: number;
  kind: NextActionKind;
}): ReactElement {
  useUiTranslation();
  const verb = nextActionVerb(kind, usePendingKind(featureId));
  return <span className={cn("cp-verb", verb.className)}>{verb.label}</span>;
}

function ConversationRow({
  entry,
  projectName,
  now,
}: {
  entry: ConversationEntry;
  projectName: string | undefined;
  now: number;
}): ReactElement {
  const { t } = useUiTranslation();
  const { conversation } = entry;
  const archived = conversation.status === "archived";
  return (
    <>
      <span className="cp-row-status">
        <ConversationStatus
          featureId={conversation.id}
          state={entry.attention}
          archived={archived}
        />
      </span>
      <span className="cp-row-title">
        <HighlightedText text={conversation.title} ranges={entry.ranges} />
      </span>
      {conversation.is_pinned && !archived && (
        <PinIcon
          aria-label={t("palette.status.pinned", "Pinned")}
          className="!size-3 text-muted-foreground"
        />
      )}
      {conversation.content_compacted_at && (
        <CompactedMark compactedAt={conversation.content_compacted_at} />
      )}
      {conversation.label && <span className="cp-label">{conversation.label}</span>}
      <span className="cp-row-meta">
        <ProjectBadge projectId={conversation.project_id} size="xs" />
        <span className="cp-row-meta-text">{projectName}</span>
      </span>
      {entry.nextAction ? (
        <NextActionVerb featureId={conversation.id} kind={entry.nextAction} />
      ) : (
        <span className="cp-row-time">{relativeTime(conversation.last_activity_at, now)}</span>
      )}
    </>
  );
}

function CommandRow({ entry }: { entry: CommandEntry }): ReactElement {
  const { command } = entry;
  return (
    <>
      <span className="cp-row-icon">{command.icon}</span>
      <span className="cp-row-title">
        <HighlightedText text={command.title} ranges={entry.ranges} />
      </span>
      {command.unavailableReason && (
        <span className="cp-row-meta">
          <span className="cp-row-meta-text">{command.unavailableReason}</span>
        </span>
      )}
      {command.shortcutId && <PaletteKeys id={command.shortcutId} />}
    </>
  );
}

function FileRow({ entry }: { entry: FileEntry }): ReactElement {
  const slash = entry.path.lastIndexOf("/");
  const name = entry.path.slice(slash + 1);
  const directory = slash > 0 ? entry.path.slice(0, slash) : "";
  return (
    <>
      <span className="cp-row-icon">
        <FileSymbolIcon fileName={name} className="flex items-center" />
      </span>
      <span className="cp-row-title">
        <HighlightedText text={name} ranges={positionsToRanges(entry.positions, slash + 1)} />
      </span>
      {directory && (
        <span className="cp-row-meta">
          <span className="cp-row-meta-text cp-path">{directory}</span>
        </span>
      )}
    </>
  );
}

function MessageRow({ entry, now }: { entry: MessageEntry; now: number }): ReactElement {
  const { t } = useUiTranslation();
  const { hit } = entry;
  return (
    <>
      <span className="cp-row-icon">
        {hit.role === "user" ? (
          <UserIcon aria-label={t("palette.role.you", "You")} />
        ) : (
          <AgentIcon aria-label={t("palette.role.agent", "Agent")} />
        )}
      </span>
      <span className="cp-row-title">
        <SnippetText snippet={hit.snippet} />
      </span>
      {hit.feature_content_compacted_at && (
        <CompactedMark compactedAt={hit.feature_content_compacted_at} />
      )}
      <span className="cp-row-meta">
        <ProjectBadge projectId={hit.project_id} size="xs" />
        <span className="cp-row-meta-text">{hit.feature_title}</span>
      </span>
      <span className="cp-row-time">{relativeTime(hit.created_at, now)}</span>
    </>
  );
}

function ProjectRow({ entry }: { entry: ProjectEntry }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      <span className="cp-row-icon">
        <ProjectBadge projectId={entry.project.id} size="sm" />
      </span>
      <span className="cp-row-title">
        <HighlightedText text={entry.project.name} ranges={entry.ranges} />
      </span>
      <span className="cp-row-meta">
        <span className="cp-row-meta-text">
          {entry.archivedCount > 0
            ? t(
                "palette.rows.projectCounts",
                "{{activeCount, number}} active · {{archivedCount, number}} archived",
                { activeCount: entry.activeCount, archivedCount: entry.archivedCount },
              )
            : t("palette.rows.projectActiveCount", "{{count, number}} active", {
                count: entry.activeCount,
              })}
        </span>
      </span>
    </>
  );
}

interface PaletteRowProps {
  entry: PaletteEntry;
  projectName: string | undefined;
  now: number;
  onPick: (entry: PaletteEntry) => void;
}

/** One result: a cmdk item keyed by the entry, so arrows, Enter and hover work as one. */
export const PaletteRow = memo(function PaletteRow({
  entry,
  projectName,
  now,
  onPick,
}: PaletteRowProps): ReactElement {
  const archived = entry.kind === "conversation" && entry.conversation.status === "archived";
  const unavailable = entry.kind === "command" && entry.command.unavailableReason !== undefined;
  return (
    <CommandPrimitive.Item
      value={entry.key}
      onSelect={() => onPick(entry)}
      data-archived={archived || undefined}
      // Still selectable: a pick says where it runs, as its shortcut does.
      data-unavailable={unavailable || undefined}
      className="cp-row"
    >
      {entry.kind === "conversation" && (
        <ConversationRow entry={entry} projectName={projectName} now={now} />
      )}
      {entry.kind === "command" && <CommandRow entry={entry} />}
      {entry.kind === "file" && <FileRow entry={entry} />}
      {entry.kind === "message" && <MessageRow entry={entry} now={now} />}
      {entry.kind === "project" && <ProjectRow entry={entry} />}
    </CommandPrimitive.Item>
  );
});
