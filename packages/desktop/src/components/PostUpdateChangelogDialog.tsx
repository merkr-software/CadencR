import { useUiTranslation } from "@/lib/i18n/ui";
import { useEffect, useState, type ReactElement } from "react";
import { ExternalLink, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { APP_VERSION } from "@/lib/app-version";
import { openFullChangelog } from "@/lib/changelog";
import { desktopBridge } from "@/lib/desktop-bridge";
import type { ChangelogBodyState } from "@/components/ChangelogBody";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { LazyChangelogBody } from "@/components/lazy/changelog-body-chunk";
import { LazyPostUpdateNewGuides } from "@/components/lazy/new-guides-chunk";

interface PostUpdateChangelogDialogProps {
  /** The version this device ran before the update. */
  previousVersion: string;
  onClose: () => void;
}

/**
 * "What's new" dialog, opened by `LaunchDialogs` on the first launch after the
 * running `APP_VERSION` changed (a fresh install never sees it).
 *
 * Fetches the release notes for the *new* (now-running) version from the
 * GitHub Releases API and renders them inline. Falls back to a "not
 * published" notice when the release body isn't available.
 */
export function PostUpdateChangelogDialog({
  previousVersion,
  onClose,
}: PostUpdateChangelogDialogProps): ReactElement {
  const { t } = useUiTranslation();
  const [changelog, setChangelog] = useState<ChangelogBodyState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    void desktopBridge
      .fetchChangelog(APP_VERSION)
      .then((markdown) => {
        if (cancelled) return;
        setChangelog(
          markdown && markdown.trim().length > 0
            ? { kind: "markdown", markdown }
            : { kind: "missing" },
        );
      })
      .catch(() => {
        if (cancelled) return;
        setChangelog({ kind: "missing" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Header and footer stay in reach when guides and notes outgrow the window. */}
      <DialogContent className="grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden />
            {t("system.changelog.updatedVersion", "Cadencr updated to v{{version}}", {
              version: APP_VERSION,
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "system.changelog.previousVersion",
              "You were on v{{version}}. Here's what's new in this release.",
              { version: previousVersion },
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          <LazyBoundary label={t("settings.nav.guides.label", "Guides")} variant="inline">
            <LazyPostUpdateNewGuides previousVersion={previousVersion} onClose={onClose} />
          </LazyBoundary>
          <LazyBoundary label={t("lazy.labels.changelog", "changelog")} variant="inline">
            <LazyChangelogBody state={changelog} scrolls={false} />
          </LazyBoundary>
        </DialogBody>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose}>
            {t("system.postUpdateChangelogDialog.dismiss", "Dismiss")}
          </Button>
          <Button
            onClick={() => {
              void openFullChangelog().then((opened) => {
                if (opened) onClose();
              });
            }}
          >
            <ExternalLink className="size-4" aria-hidden />
            {t("sidebar.updateButton.viewFullChangelog", "View full changelog")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
