import { useMemo, type ReactElement, type ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { loadHighlightCode, useHighlightLoader } from "./highlight-loader";

interface HighlightedCodeProps {
  language: string;
  code: string;
  cache?: boolean;
  /** Raw code fallback rendered while the highlighter loads or if the language is unknown. */
  fallback?: ReactNode;
  className?: string;
}

/**
 * Renders a code block's `<code>` body with lazy-loaded syntax highlighting.
 * Once the highlighter chunk is loaded, highlighting is synchronous with no
 * loading indicator. Before it lands, the plain code is shown immediately
 * alongside a visible loading status; a failed load surfaces Retry.
 */
export function HighlightedCode({
  language,
  code,
  cache = true,
  fallback,
  className,
}: HighlightedCodeProps): ReactElement {
  const { t } = useUiTranslation();
  const loader = useHighlightLoader();
  const highlighted = useMemo(
    () => (loader.status === "ready" ? loader.highlightCode(language, code, { cache }) : null),
    [cache, code, language, loader],
  );
  const plain = fallback ?? code;
  const loading = loader.status === "idle" || loader.status === "loading";

  return (
    <>
      <code aria-busy={loading || undefined} className={cn("hljs", className)}>
        {highlighted ?? plain}
      </code>
      {loading && (
        // Over the block's last line, taking no room: a line added under the
        // code then removed would move everything around the block.
        <span className="relative block h-0">
          <span
            role="status"
            className="absolute right-0 bottom-0 flex items-center gap-1 text-[11px] text-muted-foreground"
          >
            <Loader2Icon aria-hidden className="size-3 animate-spin" />
            <span>{t("markdown.code.highlighting", "Highlighting…")}</span>
          </span>
        </span>
      )}
      {loader.status === "error" && (
        <span role="alert" className="mt-1 flex items-center gap-2 text-[11px] text-destructive">
          <span>{t("markdown.code.highlightFailed", "Couldn’t load syntax highlighting.")}</span>
          <button
            type="button"
            className="underline hover:text-foreground"
            onClick={() => {
              void loadHighlightCode().catch(() => undefined);
            }}
          >
            {t("common.retry", "Retry")}
          </button>
        </span>
      )}
    </>
  );
}
