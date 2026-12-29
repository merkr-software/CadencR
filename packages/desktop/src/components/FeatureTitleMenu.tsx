import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useRef, useState, type ReactElement } from "react";
import { CopyIcon, PencilIcon, WandSparklesIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { SuppressBrowserViewWhileOpen } from "@/lib/browser-suppression";
import { copyToClipboard } from "@/lib/clipboard";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { ContextMenuActionItem } from "@/components/ContextMenuActionItem";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { FeatureRenameForm } from "./FeatureRenamePopover";

interface FeatureTitleMenuProps {
  featureId: number;
  title: string;
  isAutoRenamePending: boolean;
  onAutoRename: () => void;
  className?: string;
}

export interface FeatureTitleProps extends Omit<FeatureTitleMenuProps, "title"> {
  /** Undefined until a record of the feature, or its live title, is known. */
  title: string | undefined;
  /** Why the feature could not be loaded; shown when no title is known. */
  loadError: string | null;
  isAutoNaming: boolean;
}

/**
 * The header's title, or what holds its place. Each is as tall as the desktop
 * title's 28px line, so the title block does not shift once the title is known.
 */
export function FeatureTitle({
  title,
  loadError,
  isAutoNaming,
  ...menu
}: FeatureTitleProps): ReactElement {
  if (title !== undefined && !isAutoNaming) return <FeatureTitleMenu title={title} {...menu} />;
  if (loadError !== null && !isAutoNaming) {
    return (
      <p
        role="alert"
        title={loadError}
        className="min-w-0 truncate text-sm leading-7 text-destructive"
      >
        {loadError}
      </p>
    );
  }
  return <Skeleton className="my-1 h-5 w-40" />;
}

function FeatureTitleMenu({
  featureId,
  title,
  isAutoRenamePending,
  onAutoRename,
  className,
}: FeatureTitleMenuProps): ReactElement {
  const { t } = useUiTranslation();
  const [renameOpen, setRenameOpen] = useState(false);
  // Opening the popover synchronously from `onSelect` races with the menu's
  // own dismissal (focus + pointer events dispatched during teardown dismiss
  // the freshly-mounted popover). Defer to `onCloseAutoFocus`, which fires
  // after the menu has fully unmounted.
  const openRenameOnMenuCloseRef = useRef(false);

  const handleCopy = (): void => {
    void copyToClipboard(
      title,
      translateUi("conversation.featureTopBar.copiedFeatureName", "Copied feature name"),
    );
  };

  const handleMenuCloseAutoFocus = (event: Event): void => {
    if (!openRenameOnMenuCloseRef.current) return;
    openRenameOnMenuCloseRef.current = false;
    // Keep focus out of the h1 so the popover's FocusScope can claim the input.
    event.preventDefault();
    setRenameOpen(true);
  };

  return (
    <Popover open={renameOpen} onOpenChange={setRenameOpen}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <PopoverAnchor asChild>
            <h1
              className={cn("min-w-0 cursor-default truncate text-lg font-semibold", className)}
              onDoubleClick={() => setRenameOpen(true)}
            >
              {title}
            </h1>
          </PopoverAnchor>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={handleMenuCloseAutoFocus}>
          {/* The menu can open over a pane, where a native view would cover it. */}
          <SuppressBrowserViewWhileOpen />
          <ContextMenuActionItem icon={CopyIcon} onSelect={handleCopy}>
            {t("conversation.featureTopBar.copy", "Copy")}
          </ContextMenuActionItem>
          <ContextMenuActionItem
            icon={PencilIcon}
            onSelect={() => {
              openRenameOnMenuCloseRef.current = true;
            }}
          >
            {t("conversation.featureTopBar.rename", "Rename…")}
          </ContextMenuActionItem>
          <ContextMenuActionItem
            icon={WandSparklesIcon}
            disabled={isAutoRenamePending}
            onSelect={onAutoRename}
          >
            {t("conversation.featureTopBar.autoRename", "Auto-rename")}
          </ContextMenuActionItem>
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent align="start" className="w-80">
        <FeatureRenameForm
          featureId={featureId}
          currentTitle={title}
          open={renameOpen}
          onClose={() => setRenameOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
