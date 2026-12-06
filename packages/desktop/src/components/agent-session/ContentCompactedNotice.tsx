import { useUiTranslation } from "@/lib/i18n/ui";
import {
  memo,
  startTransition,
  useEffect,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { ImageOff } from "lucide-react";
import { useGetFeature, type Feature } from "@/api/generated";
import type { AgentPromptBarHandle } from "@/components/agent-prompt-bar-types";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { isMobileViewport } from "@/hooks/useIsMobile";
import { formatCalendarDate } from "@/lib/date-utils";
import { useAgentSessionContext } from "./agent-session-context";
import { ConversationNotice } from "./ConversationNotice";

const selectCompactedAt = (feature: Feature): string | null => feature.content_compacted_at ?? null;

/**
 * Storage cleanup removed this conversation's images and large tool outputs.
 * The service keeps the date for good (un-archiving and new messages leave it
 * set), so the notice shows on every open. It sits above the transcript,
 * outside the virtualized list, so it never moves a row; read from the
 * session's feature, which the top bar already fetched. Closing it hides it
 * until the conversation is opened again (the workspace pool keeps a hidden
 * conversation mounted, so the close is undone when it is hidden, not when it
 * remounts) and hands keyboard focus to the composer.
 */
export const ContentCompactedNotice = memo(function ContentCompactedNotice({
  composerRef,
}: {
  /** Takes keyboard focus on close, so it does not fall to the page. */
  composerRef: RefObject<Pick<AgentPromptBarHandle, "focusInput"> | null>;
}): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const { featureId } = useAgentSessionContext();
  const { data: compactedAt } = useGetFeature(featureId ?? 0, {
    query: { enabled: featureId != null, select: selectCompactedAt },
  });
  const dismissed = useDismissedUntilHidden();
  if (!compactedAt || dismissed.value) return null;

  const dismiss = (): void => {
    // Not on phone: focusing the composer would raise the on-screen keyboard.
    if (!isMobileViewport()) composerRef.current?.focusInput();
    dismissed.dismiss();
  };
  return (
    <ConversationNotice
      role="note"
      icon={ImageOff}
      title={t(
        "conversation.stream.contentCompactedNotice.compactedOn",
        "Conversation compacted on {{date}}",
        { date: formatCalendarDate(compactedAt, i18n.language) },
      )}
      dismiss={{
        onDismiss: dismiss,
        label: t("conversation.stream.contentCompactedNotice.hide", "Hide until reopened"),
      }}
    >
      {t(
        "conversation.stream.contentCompactedNotice.whatWasRemoved",
        "Images and large tool outputs were removed to save space. Messages and tool calls are kept.",
      )}
    </ConversationNotice>
  );
});

/** Closed for this visit: back as soon as the workspace is hidden. */
function useDismissedUntilHidden(): { value: boolean; dismiss: () => void } {
  const activity = useWorkspaceActivity();
  const [value, setValue] = useState(false);
  useEffect(
    () =>
      activity.subscribe(() => {
        // In a transition, so nothing renders in the commit that switches.
        if (!activity.isActive()) startTransition(() => setValue(false));
      }),
    [activity],
  );
  return { value, dismiss: () => setValue(true) };
}
