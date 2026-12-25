import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Blocks, Code2, Copy, FolderOpen, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/api-errors";
import { copyToClipboard } from "@/lib/clipboard";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import type { ListingKind } from "@/lib/marketplace-listings";
import type { OpenAuthoringProject } from "./useOpenCustomTabProject";

/** A tab (or page), or a plugin of several parts. */
type AuthoredKind = "tab" | "plugin";

const FOOTER_CLASS = "flex flex-wrap items-center gap-2 border-t border-border/50 px-4 py-3";

/** An installed plugin is updated and removed where it came from. */
export function MarketplaceActions({
  kind,
  id,
}: {
  kind: ListingKind;
  id: string;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  return (
    <div className={FOOTER_CLASS}>
      <Button
        variant="outline"
        size="xs"
        className="gap-1.5"
        onClick={() => void navigate({ to: "/marketplace/$kind/$id", params: { kind, id } })}
      >
        <Blocks className="size-3.5" aria-hidden />
        {t("customPlugins.card.viewInMarketplace", "View in Marketplace")}
      </Button>
    </div>
  );
}

/** What to do with a folder built here: go to its project, find it on disk. */
export function AuthoringActions({
  id,
  dir,
  kind,
  hasProject,
  opener,
}: {
  id: string;
  dir: string;
  kind: AuthoredKind;
  hasProject: boolean;
  opener: OpenAuthoringProject;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const opening = opener.openingId === id;
  return (
    <div className={FOOTER_CLASS}>
      <Button
        variant="outline"
        size="xs"
        className="gap-1.5"
        disabled={opening}
        onClick={() => opener.open(id, hasProject ? "open" : "setup")}
      >
        {opening ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
        ) : hasProject ? (
          <Code2 className="size-3.5" aria-hidden />
        ) : (
          <RotateCcw className="size-3.5" aria-hidden />
        )}
        {hasProject
          ? t("customTabs.customTabDetails.openProject", "Open project")
          : t("customTabs.customTabDetails.retrySetup", "Retry setup")}
      </Button>
      {isDesktopShell() ? <RevealButton dir={dir} kind={kind} /> : null}
      <Button
        variant="ghost"
        size="xs"
        className="gap-1.5"
        onClick={() => void copyToClipboard(dir, copiedMessage(kind))}
      >
        <Copy className="size-3.5" aria-hidden />
        {t("customTabs.customTabDetails.copyPath", "Copy path")}
      </Button>
    </div>
  );
}

function RevealButton({ dir, kind }: { dir: string; kind: AuthoredKind }): React.JSX.Element {
  const { t } = useUiTranslation();
  const [pending, setPending] = useState(false);
  const reveal = async (): Promise<void> => {
    setPending(true);
    try {
      await desktopBridge.revealInFinder(dir);
    } catch (error: unknown) {
      toastError(error, revealError(kind));
    } finally {
      setPending(false);
    }
  };
  return (
    <Button
      variant="ghost"
      size="xs"
      className="gap-1.5"
      disabled={pending}
      onClick={() => void reveal()}
    >
      {pending ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : (
        <FolderOpen className="size-3.5" aria-hidden />
      )}
      {t("customTabs.customTabDetails.revealFolder", "Reveal folder")}
    </Button>
  );
}

function copiedMessage(kind: AuthoredKind): string {
  return kind === "plugin"
    ? translateUi("customPlugins.card.folderCopied", "Plugin folder copied")
    : translateUi("customTabs.customTabDetails.folderCopied", "Custom tab folder copied");
}

function revealError(kind: AuthoredKind): string {
  return kind === "plugin"
    ? translateUi("customPlugins.card.revealError", "Could not reveal the plugin's folder")
    : translateUi(
        "customTabs.customTabDetails.revealError",
        "Could not reveal the custom tab's folder",
      );
}
