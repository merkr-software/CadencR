import { useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { ArrowLeftIcon, EllipsisIcon } from "lucide-react";
import {
  PHONE_SHEET_BODY_CLASS,
  PhoneSheetContent,
  PhoneSheetModeContext,
} from "@/components/PhoneSheet";
import { useWaitingActionView } from "@/components/SidebarNextActionLine";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle } from "@/components/ui/dialog";
import { useOpenGateQuickReply } from "@/hooks/useOpenGateQuickReply";
import { returnLostFocus } from "@/lib/focus-navigation";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { RowDetails, type RowDetailsProps } from "./RowDetails";

interface RowDetailsSheetProps {
  /** Gets the focus back once the sheet has closed. */
  rowRef: RefObject<HTMLElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  details: RowDetailsProps;
  /** The row's menu entries (`ContextMenuActionItem`). */
  menu: ReactNode;
  onOpenConversation: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * A row's details on a phone, where nothing hovers: a sheet that scrolls
 * through them in their order of importance, over the actions a long press on
 * a row is also there for. Those actions take the details' place in the same
 * sheet, so there is never one sheet to close behind another.
 */
export function RowDetailsSheet({
  rowRef,
  open,
  onOpenChange,
  onCloseAutoFocus,
  ...content
}: RowDetailsSheetProps): ReactElement {
  // Another sheet opens once this one has gone, or the two would fight over the focus.
  const afterCloseRef = useRef<(() => void) | null>(null);
  const close = (then?: () => void): void => {
    afterCloseRef.current = then ?? null;
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <PhoneSheetContent
        data-row-details-sheet
        onCloseAutoFocus={(event) => {
          const then = afterCloseRef.current;
          afterCloseRef.current = null;
          if (!then) onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          // Before `then`: the quick reply gives the focus back to what has it now.
          returnLostFocus(event.target, rowRef.current, { preventScroll: true });
          then?.();
        }}
      >
        <SheetViews {...content} close={close} />
      </PhoneSheetContent>
    </Dialog>
  );
}

type SheetViewsProps = Omit<
  RowDetailsSheetProps,
  "rowRef" | "open" | "onOpenChange" | "onCloseAutoFocus"
> & {
  close: (then?: () => void) => void;
};

/** Mounted with the sheet, so that it always opens on the details. */
function SheetViews({ details, menu, onOpenConversation, close }: SheetViewsProps): ReactElement {
  const { t } = useUiTranslation();
  const [view, setView] = useState<"details" | "actions">("details");
  const title = details.liveTitle ?? details.feature.title;
  if (view === "actions") {
    return (
      <>
        <div className="flex min-h-11 shrink-0 items-center gap-1 px-2">
          <Button
            variant="ghost"
            size="icon"
            className="size-11 shrink-0"
            aria-label={t("sidebar.details.back", "Back")}
            onClick={() => setView("details")}
          >
            <ArrowLeftIcon />
          </Button>
          <DialogTitle className="min-w-0 truncate text-sm font-medium">{title}</DialogTitle>
        </div>
        <PhoneSheetModeContext.Provider value={true}>
          <div className={PHONE_SHEET_BODY_CLASS}>{menu}</div>
        </PhoneSheetModeContext.Provider>
      </>
    );
  }
  const { onOpenPort, onOpenPr } = details;
  const leaving =
    <Args extends unknown[]>(act: (...args: Args) => void) =>
    (...args: Args): void => {
      close();
      act(...args);
    };
  return (
    <>
      <DialogTitle className="sr-only">{title}</DialogTitle>
      {/* From the sheet's very top, under its handle: the state's color fills it to the edge. */}
      <div
        data-row-details-scroller
        className={cn(
          "-mt-4 min-h-0 flex-1 overflow-y-auto overscroll-contain",
          // What scrolls past fades out before it reaches the handle.
          "data-scrolled:[mask-image:linear-gradient(to_bottom,transparent_0.75rem,black_1.75rem)]",
        )}
        onScroll={({ currentTarget }) =>
          currentTarget.toggleAttribute("data-scrolled", currentTarget.scrollTop > 0)
        }
      >
        {/* Drawn for a pointer: a phone reads them a size larger. */}
        <RowDetails
          {...details}
          className="w-full text-xs [zoom:1.2] [&>header]:pt-6"
          onOpenPort={leaving(onOpenPort)}
          onOpenPr={onOpenPr && leaving(onOpenPr)}
        />
      </div>
      <div className="flex shrink-0 gap-2 border-t border-border/60 px-4 pt-3 pb-2">
        {details.attention.state === "waiting" ? (
          <WaitingActions
            featureId={details.attention.sourceFeatureId}
            onOpen={leaving(onOpenConversation)}
            close={close}
          />
        ) : (
          <OpenButton onOpen={leaving(onOpenConversation)} />
        )}
        <Button
          variant="outline"
          size="icon"
          className="size-11 shrink-0"
          aria-label={t("phone.header.actions", "Conversation actions")}
          onClick={() => setView("actions")}
        >
          <EllipsisIcon />
        </Button>
      </div>
    </>
  );
}

function OpenButton({
  onOpen,
  secondary = false,
}: {
  onOpen: () => void;
  secondary?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button
      variant={secondary ? "outline" : "default"}
      className={cn("h-11 min-w-0", secondary ? "shrink-0" : "flex-1")}
      onClick={onOpen}
    >
      {t("common.open", "Open")}
    </Button>
  );
}

/** On a waiting conversation, answering comes first where the request can be answered from here. */
function WaitingActions({
  featureId,
  onOpen,
  close,
}: {
  featureId: number;
  onOpen: () => void;
  close: (then?: () => void) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { quickReply } = useWaitingActionView(featureId);
  const openQuickReply = useOpenGateQuickReply();
  if (!quickReply) return <OpenButton onOpen={onOpen} />;
  return (
    <>
      <Button
        className="h-11 min-w-0 flex-1"
        onClick={() => close(() => openQuickReply(featureId))}
      >
        {/* Never "Approve": it opens the choices, it makes none. */}
        <span className="truncate">{t("sidebar.nextAction.respond", "Respond")}</span>
      </Button>
      <OpenButton onOpen={onOpen} secondary />
    </>
  );
}
