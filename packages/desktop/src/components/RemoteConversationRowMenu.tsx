import type { ReactElement } from "react";
import {
  ArchiveIcon,
  ArrowRightIcon,
  MailIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  TagIcon,
} from "lucide-react";
import { ContextMenuActionItem } from "@/components/ContextMenuActionItem";
import { CopyFeatureItems } from "@/components/ProjectFeatureContextMenu";
import { pinActionLabel } from "@/components/ProjectFeatureRowParts";
import { ContextMenuLabel, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useUiTranslation } from "@/lib/i18n/ui";
import { remoteOnlyReason } from "@/lib/mesh/remote-workspace";
import type { RemoteConversation } from "@/lib/mesh/sidebar-merge";

/**
 * The row menu of another machine's conversation: the local row's entries,
 * in its order. Open and Copy title work from here; the rest act on this
 * machine's records and checkout (pin, rename, unread mark, label, branch,
 * worktree, archive), so they are greyed and the menu's last line says where
 * they run.
 */
export function RemoteConversationRowMenu({
  conversation,
  onOpen,
}: {
  conversation: RemoteConversation;
  onOpen: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { title, is_pinned } = conversation.feature;
  return (
    <>
      <ContextMenuActionItem icon={ArrowRightIcon} onSelect={onOpen}>
        {t("common.open", "Open")}
      </ContextMenuActionItem>
      <ContextMenuActionItem icon={is_pinned ? PinOffIcon : PinIcon} disabled>
        {pinActionLabel(is_pinned)}
      </ContextMenuActionItem>
      <ContextMenuActionItem icon={PencilIcon} disabled>
        {t("project.featureContextMenu.rename", "Rename")}
      </ContextMenuActionItem>
      <ContextMenuActionItem icon={MailIcon} disabled>
        {t("project.featureContextMenu.markAsUnread", "Mark as unread")}
      </ContextMenuActionItem>
      <ContextMenuActionItem icon={TagIcon} disabled>
        {t("sidebar.projectFeatureRowParts.setLabel", "Set label")}
      </ContextMenuActionItem>
      <ContextMenuSeparator />
      {/* No branch or worktree of this machine: those two are greyed. */}
      <CopyFeatureItems featureTitle={title} branch="" worktreePath="" />
      <ContextMenuSeparator />
      <ContextMenuActionItem icon={ArchiveIcon} variant="destructive" disabled>
        {t("sidebar.row.archive", "Archive")}
      </ContextMenuActionItem>
      <ContextMenuSeparator />
      <ContextMenuLabel
        data-remote-unavailable-reason
        className="max-w-64 text-xs font-normal text-muted-foreground"
      >
        {remoteOnlyReason(conversation.machineName)}
      </ContextMenuLabel>
    </>
  );
}
