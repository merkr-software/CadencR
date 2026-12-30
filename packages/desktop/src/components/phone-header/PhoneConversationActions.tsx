import type { ReactElement, ReactNode } from "react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  Loader2Icon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
} from "lucide-react";

import {
  getUpdateFeaturePinnedMutationKey,
  getUpdateFeatureStatusMutationKey,
  useGetFeature,
} from "@/api/generated";
import { PHONE_SHEET_ROW_CLASS, PhoneSheetHeading } from "@/components/PhoneSheet";
import { pinActionLabel } from "@/components/ProjectFeatureRowParts";
import { useFeatureWritePending } from "@/hooks/query-activity";
import { useFeatureRowMutations } from "@/hooks/useFeatureRowMutations";
import { runShortcutAction } from "@/lib/command-palette/shortcut-actions";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

const NO_FEATURES: never[] = [];

/**
 * The conversation's own actions in the phone's "…" sheet, those its row's
 * swipe has in the list: Pin and Archive, or Unarchive and Delete once
 * archived. Archive and Delete run the open conversation's shortcut, so they
 * ask and offer the same options as everywhere else.
 */
export function PhoneConversationActions({
  featureId,
  projectId,
  onHandOff,
}: {
  featureId: number;
  projectId: number;
  /** Closes the sheet and leaves focus to the dialog about to open. */
  onHandOff: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { data: feature } = useGetFeature(featureId);
  const { togglePin, unarchive } = useFeatureRowMutations({
    activeFeatureId: null,
    activeFeatures: NO_FEATURES,
    projectId,
  });
  const pinning = useFeatureWritePending(getUpdateFeaturePinnedMutationKey(), featureId);
  const unarchiving = useFeatureWritePending(getUpdateFeatureStatusMutationKey(), featureId);
  if (!feature) return null;
  const archived = feature.status === "archived";
  const archiveOrDelete = (): void => {
    onHandOff();
    runShortcutAction("delete-feature");
  };
  return (
    <>
      <PhoneSheetHeading className="px-2">
        {t("phone.header.conversation", "Conversation")}
      </PhoneSheetHeading>
      {archived ? (
        <>
          <ActionRow
            icon={<ArchiveRestoreIcon />}
            pending={unarchiving}
            onClick={() => unarchive(featureId)}
          >
            {t("project.featureContextMenu.unarchive", "Unarchive")}
          </ActionRow>
          <ActionRow icon={<TrashIcon />} destructive onClick={archiveOrDelete}>
            {t("phone.header.delete", "Delete…")}
          </ActionRow>
        </>
      ) : (
        <>
          <ActionRow
            icon={feature.is_pinned ? <PinOffIcon /> : <PinIcon />}
            pending={pinning}
            onClick={() => togglePin(featureId, !feature.is_pinned)}
          >
            {pinActionLabel(feature.is_pinned, t)}
          </ActionRow>
          <ActionRow icon={<ArchiveIcon />} onClick={archiveOrDelete}>
            {t("phone.header.archive", "Archive…")}
          </ActionRow>
        </>
      )}
    </>
  );
}

function ActionRow({
  icon,
  pending = false,
  destructive = false,
  onClick,
  children,
}: {
  icon: ReactNode;
  pending?: boolean;
  destructive?: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      disabled={pending}
      aria-busy={pending || undefined}
      className={cn(
        PHONE_SHEET_ROW_CLASS,
        "[&_svg]:size-4 [&_svg]:shrink-0",
        destructive && "text-destructive",
      )}
      onClick={onClick}
    >
      {pending ? <Loader2Icon className="animate-spin" /> : icon}
      <span className="truncate">{children}</span>
    </button>
  );
}
