import { useUiTranslation } from "@/lib/i18n/ui";
/**
 * Local-image renderer for the editor's Markdown preview. Repo-relative image
 * paths in a README (`<img src="docs/logo.png">` or `![](./logo.png)`) can't be
 * loaded by URL — the renderer CSP forbids the API origin and there is no
 * file:// access. Instead we resolve the path relative to the previewed file's
 * directory, fetch the bytes through the `read-image` endpoint, and hand the
 * `<img>` a `blob:` object URL (which the CSP allows).
 *
 * Wired into the generic Markdown renderer via `MarkdownImageProvider`; the
 * per-file resolution context is supplied through `PreviewImageProvider`.
 */
import { createContext, useContext, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { ImageOffIcon, Loader2Icon } from "lucide-react";
import { apiErrorMessage } from "@/lib/api-errors";
import { isImageFile } from "@/lib/file-language";
import { readImageBlob, readImageBlobQueryKey } from "@/lib/read-image-blob";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { PlainMarkdownImage, type MarkdownImageProps } from "@/components/markdown-image";
import { isNotFoundError, resolvePreviewLocalPathCandidates } from "./preview-path-resolution";

interface PreviewImageContextValue {
  projectId: number;
  featureId: number;
  /** Directory of the previewed file (workspace-relative or canonical absolute). */
  baseDir: string;
}

const PreviewImageContext = createContext<PreviewImageContextValue | null>(null);
export const PreviewImageProvider = PreviewImageContext.Provider;

async function readFirstAvailableImageBlob(
  projectId: number,
  featureId: number,
  candidates: readonly string[],
  signal?: AbortSignal,
): Promise<Blob> {
  let lastError: unknown;
  for (let index = 0; index < candidates.length; index++) {
    try {
      return await readImageBlob(projectId, featureId, candidates[index], signal);
    } catch (error) {
      lastError = error;
      if (!isNotFoundError(error) || index === candidates.length - 1) throw error;
    }
  }
  throw lastError;
}

export function PreviewMarkdownImage(props: MarkdownImageProps): ReactElement {
  const context = useContext(PreviewImageContext);
  const candidates =
    context && props.src
      ? resolvePreviewLocalPathCandidates(context.baseDir, props.src, {
          stripQueryHash: true,
        }).filter(isImageFile)
      : [];
  // `read-image` only serves the bitmap formats `isImageFile` allows; everything
  // else (remote URLs, unsupported local files like `.svg`) falls through to a
  // plain <img>.
  if (context && candidates.length > 0) {
    return (
      <LocalPreviewImage
        projectId={context.projectId}
        featureId={context.featureId}
        candidates={candidates}
        {...props}
      />
    );
  }
  return <PlainMarkdownImage {...props} />;
}

interface LocalPreviewImageProps extends MarkdownImageProps {
  projectId: number;
  featureId: number;
  candidates: readonly string[];
}

function LocalPreviewImage({
  projectId,
  featureId,
  candidates,
  src,
  alt,
  title,
  width,
  height,
}: LocalPreviewImageProps): ReactElement {
  const { t } = useUiTranslation();
  const cachePath = candidates.join("\0");
  const query = useQuery({
    queryKey: readImageBlobQueryKey(projectId, featureId, cachePath),
    queryFn: ({ signal }) => readFirstAvailableImageBlob(projectId, featureId, candidates, signal),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const objectUrl = useObjectUrl(query.data);

  if (query.error) {
    const message = apiErrorMessage(
      query.error,
      t("workspace.editor.previewMarkdownImage.loadFailed", "Failed to load image"),
    );
    return (
      <span
        title={message}
        className="my-2 inline-flex items-center gap-1.5 rounded border border-border bg-muted px-2 py-1 text-xs text-muted-foreground"
      >
        <ImageOffIcon className="size-3.5 shrink-0" />
        <span className="truncate">{alt || src}</span>
      </span>
    );
  }

  if (!objectUrl) {
    return (
      <span className="my-2 inline-flex items-center gap-1.5 rounded border border-border bg-muted px-2 py-1 text-xs text-muted-foreground">
        <Loader2Icon className="size-3.5 shrink-0 animate-spin" />
        <span className="truncate">{alt || src}</span>
      </span>
    );
  }

  return (
    <img
      src={objectUrl}
      alt={alt ?? ""}
      title={title}
      width={width}
      height={height}
      className="my-2 h-auto max-w-full rounded"
    />
  );
}
