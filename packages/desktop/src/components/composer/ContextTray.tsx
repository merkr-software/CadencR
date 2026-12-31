import { contextItemDetail, contextItemLabel } from "@/lib/composer-context-presentation";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ClipboardPaste,
  FileText,
  GitPullRequest,
  Loader2,
  MessageSquareCode,
  SquareTerminal,
  TextSelect,
  TicketIcon,
  X,
} from "lucide-react";
import { LightboxThumbnail } from "@/components/image-lightbox/LightboxThumbnail";
import type { ImageAttachment } from "@/hooks/useImageAttachments";
import { openImageLightbox, type LightboxImage } from "@/stores/image-lightbox-store";
import {
  useComposerContextItems,
  useComposerContextStore,
  type ComposerContextItem,
  type ComposerContextKind,
} from "@/stores/composer-context-store";
import { useWorkspaceHasGit } from "@/hooks/useProjectGit";
import { cn } from "@/lib/utils";
import { useComposerContext } from "./ComposerContext";
import { PreparedConversationNotice } from "./PreparedConversationNotice";
import { PullRequestLinkSuggestion } from "./PullRequestLinkSuggestion";
import { ReviewCommentsSuggestion } from "./ReviewCommentsSuggestion";

const KIND_ICON: Record<ComposerContextKind, typeof FileText> = {
  pasted: ClipboardPaste,
  selection: TextSelect,
  terminal: SquareTerminal,
  pull_request: GitPullRequest,
  review: MessageSquareCode,
  ticket: TicketIcon,
};

/**
 * Everything the next prompt will carry beyond its text, as removable chips
 * at the top of the composer card: images and files (named), long pastes, an
 * editor selection, terminal output, a pull request, review comments. What
 * the agent will receive is visible before Send — never implicit.
 */
export const ContextTray = memo(function ContextTray(): ReactElement | null {
  const { t } = useUiTranslation();
  const { composerKey: key, attachments } = useComposerContext();
  const items = useComposerContextItems(key);
  const remove = useCallback(
    (id: string) => useComposerContextStore.getState().remove(key, id),
    [key],
  );
  const suggestions = useWorkspaceHasGit() && (
    <>
      <ReviewCommentsSuggestion />
      <PullRequestLinkSuggestion />
    </>
  );
  const hasContent = attachments.items.length > 0 || items.length > 0;
  const loading = attachments.isRestoring && (
    <Chip
      icon={<Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
      label={t("conversation.composer.draftAttachments.loading", "Loading attachments…")}
    />
  );
  return (
    <div
      data-context-tray
      aria-label={t(
        "conversation.composer.contextTray.contextSentWithThisMessage",
        "Context sent with this message",
      )}
      className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5 empty:hidden"
    >
      <PreparedConversationNotice />
      {loading}
      {hasContent && (
        <ChipRow count={attachments.items.length + items.length}>
          <AttachmentChips items={attachments.items} onRemove={attachments.remove} />
          {items.map((item) => (
            <ContextChip key={item.id} item={item} onRemove={remove} />
          ))}
        </ChipRow>
      )}
      {suggestions}
    </div>
  );
});

/**
 * The chips wrap with the rest of the tray on desktop. On a phone they keep to
 * one line that scrolls sideways, edge to edge: each line they would wrap onto
 * is a line the draft loses above the keyboard.
 */
function ChipRow({ count, children }: { count: number; children: ReactNode }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useRevealAddedChip(ref, count);
  return (
    <div
      ref={ref}
      data-context-chips
      className="contents phone:-mx-3 phone:flex phone:min-w-0 phone:basis-[calc(100%+1.5rem)] phone:gap-1.5 phone:overflow-x-auto phone:overscroll-x-contain phone:px-3 phone:[scrollbar-width:none]"
    >
      {children}
    </div>
  );
}

/** Scrolls the phone's line to a chip just added, which may be past its edge. */
function useRevealAddedChip(ref: RefObject<HTMLDivElement | null>, count: number): void {
  const known = useRef<readonly Element[]>([]);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const chips = [...row.children];
    const added = chips.findLast((chip) => !known.current.includes(chip));
    known.current = chips;
    if (!(added instanceof HTMLElement) || row.scrollWidth <= row.clientWidth) return;
    // Not `scrollIntoView`, which may also scroll the page iOS keeps pinned
    // above its keyboard.
    const chip = added.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    row.scrollLeft += chip.left + chip.width / 2 - (box.left + box.width / 2);
  }, [count, ref]);
}

function ContextChip({
  item,
  onRemove,
}: {
  item: ComposerContextItem;
  onRemove: (id: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const Icon = KIND_ICON[item.kind];
  return (
    <Chip
      icon={<Icon className="size-3.5 shrink-0 text-muted-foreground" />}
      label={contextItemLabel(t, item)}
      detail={contextItemDetail(t, item)}
      wideDetail={item.kind === "ticket"}
      title={item.content.length > 400 ? `${item.content.slice(0, 400)}…` : item.content}
      onRemove={() => onRemove(item.id)}
    />
  );
}

/** Image and file attachments as chips; an image opens in the lightbox. */
export function AttachmentChips({
  items,
  onRemove,
}: {
  items: ImageAttachment[];
  onRemove: (id: string) => void;
}): ReactElement {
  const viewable = useMemo(
    () =>
      items
        .filter((attachment) => attachment.kind === "image" && attachment.previewUrl)
        .map((attachment): LightboxImage => ({
          id: attachment.id,
          src: attachment.previewUrl,
          alt: attachment.fileName,
          fileName: attachment.fileName,
          mediaType: attachment.mimeType,
        })),
    [items],
  );
  return (
    <>
      {items.map((attachment) => {
        const index = viewable.findIndex((image) => image.id === attachment.id);
        const icon =
          index >= 0 ? (
            <LightboxThumbnail
              src={attachment.previewUrl}
              alt={attachment.fileName}
              onOpen={() => openImageLightbox(viewable, index)}
              className="size-5 shrink-0 overflow-hidden rounded-[4px]"
              imageClassName="size-full object-cover"
            />
          ) : (
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
          );
        return (
          <Chip
            key={attachment.id}
            icon={icon}
            label={attachment.fileName}
            onRemove={() => onRemove(attachment.id)}
          />
        );
      })}
    </>
  );
}

function Chip({
  icon,
  label,
  detail,
  wideDetail = false,
  title,
  onRemove,
  children,
}: {
  icon: ReactNode;
  label: string;
  detail?: string;
  /** The detail is the long part (a ticket's title): it is cut, not the label. */
  wideDetail?: boolean;
  title?: string;
  onRemove?: () => void;
  children?: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span
      title={title}
      className="group/chip inline-flex h-7 max-w-[280px] items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 pr-1 pl-1.5 text-[12px] phone:h-8 phone:shrink-0 phone:pr-0"
    >
      {icon}
      <span
        className={cn(
          "font-medium text-foreground/90",
          wideDetail ? "shrink-0" : "min-w-0 truncate",
        )}
      >
        {label}
      </span>
      {detail && (
        <span className={cn("text-muted-foreground", wideDetail ? "min-w-0 truncate" : "shrink-0")}>
          {detail}
        </span>
      )}
      {children}
      {onRemove && (
        <button
          type="button"
          aria-label={t("conversation.composer.contextTray.removeItem", "Remove {{label}}", {
            label,
          })}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground phone:size-8"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}
