import { useUiTranslation } from "@/lib/i18n/ui";
import { Suspense, useId, useLayoutEffect, useState, type ReactElement } from "react";
import { LayoutDashboardIcon } from "lucide-react";
import { useGetVisualVersion } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { HtmlVisual } from "@/components/visuals/visual-loaders";
import { INITIAL_HEIGHT } from "@/components/visuals/visual-frame-height";
import { VisualError, VisualLoading } from "@/components/visuals/VisualStatus";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";
import { apiErrorMessage } from "@/lib/api-errors";
import type { VisualArtifactRef } from "@/lib/visual-artifact";
import { rememberedHeight } from "@/lib/visuals/height-cache";

interface VisualArtifactVersionProps {
  visualId: number;
  version: number;
  /**
   * The reader asked for this version: keep the transcript where it is while
   * it loads and grows, instead of following the bottom.
   */
  holdScroll?: boolean;
}

/**
 * One version of a visual, fetched from the service (versions never change,
 * so once is enough) and drawn by the very renderer of a reply's
 * ` ```cadencr-html ` fence: same chrome, sizing, full screen and theme.
 */
export function VisualArtifactVersion({
  visualId,
  version,
  holdScroll = false,
}: VisualArtifactVersionProps): ReactElement {
  const { t } = useUiTranslation();
  const query = useGetVisualVersion(visualId, version, {
    query: { staleTime: Number.POSITIVE_INFINITY },
  });
  // The response lands after the click's suppression window.
  useLayoutEffect(() => {
    if (holdScroll) suppressAutoScrollPin();
  }, [holdScroll, query.data, query.isError]);
  // Its source is not here yet to look its height up by: the version stands for it.
  const heightAlias = `visual-artifact:${visualId}:${version}`;
  const loading = (
    <VisualLoading
      label={t("conversation.stream.visual.loadingHtml", "Loading visual…")}
      height={rememberedHeight(heightAlias) ?? INITIAL_HEIGHT}
    />
  );
  if (query.data) {
    return (
      <Suspense fallback={loading}>
        <HtmlVisual code={query.data.html} heightAlias={heightAlias} />
      </Suspense>
    );
  }
  if (query.isError) {
    return (
      <VisualError
        message={apiErrorMessage(
          query.error,
          t("conversation.stream.visualArtifact.couldNotLoad", "Could not load this visual"),
          t,
        )}
      />
    );
  }
  return loading;
}

/**
 * A version a later one replaced: one line (the visual's mark, its title, its
 * version) that opens to the visual and folds back. Its HTML is fetched only
 * once opened.
 */
export function SupersededVisualLine({ artifact }: { artifact: VisualArtifactRef }): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const toggle = (): void => {
    // Keep the viewport put while the row changes height instead of re-pinning.
    suppressAutoScrollPin();
    setOpen((previous) => !previous);
  };
  return (
    <div data-visual-version="superseded">
      <div className="my-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <LayoutDashboardIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate font-medium">
          {artifact.title.trim() || t("conversation.stream.visual.visual", "Visual")}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground/70">
          {t("conversation.stream.visualArtifact.version", "v{{version}}", {
            version: artifact.version,
          })}
        </span>
        <span aria-hidden>·</span>
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto shrink-0 p-0 text-xs font-medium"
          aria-expanded={open}
          aria-controls={regionId}
          onClick={toggle}
        >
          {open
            ? t("conversation.stream.visualArtifact.hide", "Hide")
            : t("conversation.stream.visualArtifact.show", "Show")}
        </Button>
      </div>
      <div id={regionId}>
        {open && (
          <VisualArtifactVersion
            visualId={artifact.visualId}
            version={artifact.version}
            holdScroll
          />
        )}
      </div>
    </div>
  );
}
