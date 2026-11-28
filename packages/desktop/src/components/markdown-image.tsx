import { useUiTranslation } from "@/lib/i18n/ui";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactEventHandler,
  type ReactNode,
} from "react";
import { ImageOffIcon, Loader2Icon, Maximize2Icon } from "lucide-react";
import {
  forgetImageSize,
  imageBox,
  rememberImageSize,
  useImageSize,
  useKnownImageSize,
  type ImageSize,
} from "@/components/markdown-image-size";

/** Internal Streamdown marker: render a loader, never fetch it as an image. */
export const INCOMPLETE_MARKDOWN_IMAGE_SRC = "streamdown:incomplete-image";

export interface MarkdownImageProps {
  src?: string;
  alt?: string;
  title?: string;
  width?: string | number;
  height?: string | number;
}

/**
 * Component the Markdown renderer delegates `<img>` rendering to. Provided
 * where images need fetching outside the renderer's CSP (the editor preview
 * resolves repo-relative paths to files; agent chat loads the local paths an
 * agent posts; pull requests and the changelog proxy remote images); left null
 * elsewhere, where images are rendered as a plain `<img>`.
 */
export type MarkdownImageRenderer = ComponentType<MarkdownImageProps>;

const MarkdownImageContext = createContext<MarkdownImageRenderer | null>(null);
export const MarkdownImageProvider = MarkdownImageContext.Provider;

/** `data:` and `blob:` sources are what the CSP already permits. */
export function isDirectSource(src: string): boolean {
  return src.startsWith("data:") || src.startsWith("blob:");
}

/**
 * A plain, overflow-safe `<img>` — the shared presentation for markdown images.
 * Inline and middle-aligned: badges share a text line with headings and prose.
 */
export function PlainMarkdownImage({
  src,
  alt,
  title,
  width,
  height,
  loading = "lazy",
  onError,
  onLoad,
}: MarkdownImageProps & {
  /** `eager` for bytes already in memory: lazy loading waits until the image is on screen. */
  loading?: "lazy" | "eager";
  onError?: ReactEventHandler<HTMLImageElement>;
  onLoad?: ReactEventHandler<HTMLImageElement>;
}): ReactElement {
  return (
    <img
      src={src}
      alt={alt ?? ""}
      title={title}
      width={width}
      height={height}
      onError={onError}
      onLoad={onLoad}
      loading={loading}
      className={MARKDOWN_IMAGE_CLASS}
    />
  );
}

const MARKDOWN_IMAGE_CLASS = "inline-block h-auto max-w-full rounded align-middle";
/** The expandable image's button, without its interaction styles. */
const EXPANDABLE_IMAGE_BOX_CLASS = "relative inline-block max-w-full rounded align-middle";

/** A transparent picture with `size`'s ratio and no size of its own. */
function placeholderSource({ width, height }: ImageSize): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"/>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Holds the box `size` while the image's bytes load. It is an `<img>` with the
 * image's own attributes and classes, so it sizes as the image does wherever it
 * sits: in a table cell, a non-replaced box would not shrink with the column.
 */
function ReservedImageBox({
  size,
  label,
  expandable,
}: {
  size: ImageSize;
  label: string;
  expandable: boolean;
}): ReactElement {
  const box = (
    <img
      src={placeholderSource(size)}
      alt={label}
      aria-busy="true"
      width={size.width}
      height={size.height}
      className={`${MARKDOWN_IMAGE_CLASS} animate-pulse bg-muted`}
    />
  );
  return expandable ? <span className={EXPANDABLE_IMAGE_BOX_CLASS}>{box}</span> : box;
}

/**
 * Clickable markdown image that opens full screen when clicking anywhere on
 * the image or its floating top-right button. Rendered as an inline-block
 * `<button>` so it remains valid phrasing content inside `<p>`.
 */
function ExpandableMarkdownImage({
  onExpand,
  onError,
  onLoad,
  ...props
}: MarkdownImageProps & {
  onExpand: () => void;
  loading?: "lazy" | "eager";
  onError?: ReactEventHandler<HTMLImageElement>;
  onLoad?: ReactEventHandler<HTMLImageElement>;
}): ReactElement {
  const { t } = useUiTranslation();
  const [isTiny, setIsTiny] = useState(false);
  const handleLoad: ReactEventHandler<HTMLImageElement> = (event) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    setIsTiny(naturalWidth > 0 && naturalHeight > 0 && Math.min(naturalWidth, naturalHeight) < 48);
    onLoad?.(event);
  };
  const label = props.alt
    ? t("conversation.stream.markdownImage.fullScreen", "Full screen: {{image}}", {
        image: props.alt,
      })
    : t("conversation.stream.markdownImage.fullScreenLabel", "Full screen");
  return (
    <button
      type="button"
      onClick={onExpand}
      title={props.title ?? t("conversation.stream.markdownImage.fullScreenLabel", "Full screen")}
      aria-label={label}
      className={`${EXPANDABLE_IMAGE_BOX_CLASS} group/mdimg cursor-zoom-in text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
    >
      <PlainMarkdownImage {...props} onError={onError} onLoad={handleLoad} />
      {!isTiny && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-2 top-2 z-10 flex size-6 items-center justify-center rounded-md border border-border bg-background/80 text-foreground opacity-0 backdrop-blur-sm transition-opacity group-hover/mdimg:opacity-100 group-focus-visible/mdimg:opacity-100"
        >
          <Maximize2Icon className="size-3.5" />
        </span>
      )}
    </button>
  );
}

/** The inline chip's shell, shared with the forge's "Load image" button. */
export const MARKDOWN_IMAGE_NOTICE_CLASS =
  "inline-flex max-w-full items-center gap-1.5 rounded border border-border bg-muted px-2 py-1 align-middle text-xs text-muted-foreground";

/**
 * Inline chip standing in for a proxied image that is loading, deferred, or
 * failed — the icon says which, and `title` carries a failure's reason.
 */
export function MarkdownImageNotice({
  children,
  label,
  title,
}: {
  children: ReactNode;
  label: string;
  title?: string;
}): ReactElement {
  return (
    <span title={title} className={MARKDOWN_IMAGE_NOTICE_CLASS}>
      {children}
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * A markdown image whose bytes came through a proxy: a chip while `url` is
 * pending, a chip carrying `errorMessage` once the fetch failed, else the image.
 */
export function ProxiedMarkdownImage({
  url,
  errorMessage,
  onExpand,
  sizeKey,
  ...props
}: MarkdownImageProps & {
  url: string | null;
  errorMessage: string | null;
  onExpand?: () => void;
  /** Identifies the image across mounts: its box is held from the first layout once seen. */
  sizeKey?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const known = useKnownImageSize(sizeKey);
  // A file that no longer loads holds no box the next time it is shown, nor
  // the size a decode still under way learns after the error.
  useEffect(() => {
    if (errorMessage !== null && sizeKey !== undefined && known) forgetImageSize(sizeKey);
  }, [errorMessage, sizeKey, known]);
  const label = props.alt || props.src || t("conversation.stream.markdownImage.image", "image");
  if (errorMessage) {
    return (
      <MarkdownImageNotice title={errorMessage} label={label}>
        <ImageOffIcon className="size-3.5 shrink-0" aria-hidden />
      </MarkdownImageNotice>
    );
  }
  if (!url) {
    const box = sizeKey === undefined ? null : imageBox(known, props.width, props.height);
    if (box)
      return <ReservedImageBox size={box} label={label} expandable={onExpand !== undefined} />;
    return <ImageLoadingNotice label={label} />;
  }
  return (
    <DecodedMarkdownImage
      key={url}
      {...props}
      src={url}
      onExpand={onExpand}
      sizeKey={sizeKey}
      label={label}
    />
  );
}

function ImageLoadingNotice({ label }: { label: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <MarkdownImageNotice label={label}>
      <Loader2Icon
        className="size-3.5 shrink-0 animate-spin"
        aria-label={t("conversation.stream.markdownImage.loadingImage", "Loading image")}
      />
    </MarkdownImageNotice>
  );
}

/** Fetching bytes can succeed even when the browser cannot decode them. */
export function DecodedMarkdownImage({
  onExpand,
  sizeKey,
  label,
  ...props
}: MarkdownImageProps & {
  onExpand?: () => void;
  /** Identifies the image across mounts: its box is held from the first layout once seen. */
  sizeKey?: string;
  /** What the chip shown while it decodes calls it: a proxied image's source, not its blob URL. */
  label?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState(false);
  if (failed) return <UndecodableImageNotice alt={props.alt} />;
  if (sizeKey !== undefined && props.src) {
    return (
      <SizedMarkdownImage
        {...props}
        src={props.src}
        sizeKey={sizeKey}
        label={label ?? (props.alt || t("conversation.stream.markdownImage.image", "image"))}
        onExpand={onExpand}
        onError={() => {
          // Bytes that do not display hold no box the next time either.
          forgetImageSize(sizeKey);
          setFailed(true);
        }}
      />
    );
  }
  if (onExpand) {
    return (
      <ExpandableMarkdownImage {...props} onExpand={onExpand} onError={() => setFailed(true)} />
    );
  }
  return <PlainMarkdownImage {...props} onError={() => setFailed(true)} />;
}

function UndecodableImageNotice({ alt }: { alt?: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <MarkdownImageNotice
      title={t(
        "conversation.stream.markdownImage.couldNotDisplayThisImage",
        "Could not display this image.",
      )}
      label={alt || t("conversation.stream.markdownImage.image", "image")}
    >
      <ImageOffIcon className="size-3.5 shrink-0" aria-hidden />
    </MarkdownImageNotice>
  );
}

/**
 * A decoded image that enters the layout at its final size: the size seen last
 * time, else the one an off-screen decode finds first (a loading chip until
 * then), fitted to any `width`/`height` its markdown gives. It loads eagerly —
 * its bytes are in memory — and corrects the remembered size if the file
 * changed since.
 */
function SizedMarkdownImage({
  sizeKey,
  label,
  onExpand,
  onError,
  ...props
}: MarkdownImageProps & {
  src: string;
  sizeKey: string;
  label: string;
  onExpand?: () => void;
  onError: () => void;
}): ReactElement {
  const sizing = useImageSize(sizeKey, props.src);
  if (sizing.status === "decoding") {
    // A box its markdown sizes on both sides holds while the bytes decode.
    const given = imageBox(undefined, props.width, props.height);
    if (given)
      return <ReservedImageBox size={given} label={label} expandable={onExpand !== undefined} />;
    return <ImageLoadingNotice label={label} />;
  }
  const box = imageBox(
    sizing.status === "known" ? sizing.size : undefined,
    props.width,
    props.height,
  );
  // Every renderer of this image re-renders if its size changed.
  const onLoad: ReactEventHandler<HTMLImageElement> = (event) =>
    rememberImageSize(sizeKey, {
      width: event.currentTarget.naturalWidth,
      height: event.currentTarget.naturalHeight,
    });
  const imageProps = {
    ...props,
    width: box?.width ?? props.width,
    height: box?.height ?? props.height,
    loading: "eager" as const,
    onError,
    onLoad,
  };
  return onExpand ? (
    <ExpandableMarkdownImage {...imageProps} onExpand={onExpand} />
  ) : (
    <PlainMarkdownImage {...imageProps} />
  );
}

/**
 * `img` override for the Markdown renderer. When a context renderer is present
 * it handles the image (e.g. loading local repo files); otherwise the image is
 * rendered as a plain `<img>`.
 */
export function MarkdownImg(props: MarkdownImageProps): ReactElement {
  const { t } = useUiTranslation();
  const Renderer = useContext(MarkdownImageContext);
  if (props.src === INCOMPLETE_MARKDOWN_IMAGE_SRC) {
    return (
      <ImageLoadingNotice
        label={props.alt || t("conversation.stream.markdownImage.image", "image")}
      />
    );
  }
  return Renderer ? <Renderer {...props} /> : <PlainMarkdownImage {...props} />;
}
