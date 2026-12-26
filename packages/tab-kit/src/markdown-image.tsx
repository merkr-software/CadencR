import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { ImageIcon, ImageOffIcon, Loader2Icon } from "lucide-react";
import {
  MARKDOWN_IMAGE_CLASS,
  MARKDOWN_IMAGE_LOAD_CLASS,
  MARKDOWN_IMAGE_NOTICE_CLASS,
} from "@/components/markdown/shared/classes";
import { cn } from "@/lib/utils";

export type LoadImage = (src: string) => Promise<Blob>;

/** As many as a pull request description loads by itself in the desktop app. */
const MAX_AUTOMATIC_IMAGES = 4;

interface ImageLoading {
  load: LoadImage;
  /** Addresses that load without being asked for. */
  automatic: Set<string>;
}

const ImageLoadingContext = createContext<ImageLoading | null>(null);

/** One text's images: how to fetch them, and how many come by themselves. */
export function ImageLoader({
  load,
  children,
}: {
  load: LoadImage | undefined;
  children: ReactNode;
}): ReactElement {
  const loading = useMemo(() => (load ? { load, automatic: new Set<string>() } : null), [load]);
  return <ImageLoadingContext.Provider value={loading}>{children}</ImageLoadingContext.Provider>;
}

interface ImageProps {
  src?: string;
  alt?: string;
  title?: string;
  width?: string | number;
  height?: string | number;
}

export function MarkdownImage(props: ImageProps): ReactElement {
  const loading = useContext(ImageLoadingContext);
  if (!props.src || !loading) return <Notice label={props.alt || "Image"} icon="idle" />;
  return <DeferredImage key={props.src} {...props} src={props.src} loading={loading} />;
}

function claim({ automatic }: ImageLoading, src: string): boolean {
  if (automatic.has(src)) return true;
  if (automatic.size >= MAX_AUTOMATIC_IMAGES) return false;
  automatic.add(src);
  return true;
}

function DeferredImage({
  loading,
  ...props
}: ImageProps & { src: string; loading: ImageLoading }): ReactElement {
  const [automatic] = useState(() => claim(loading, props.src));
  const [asked, setAsked] = useState(false);
  const label = props.alt || props.src;
  if (automatic || asked) {
    return (
      <NearScreen label={label}>
        <LoadedImage {...props} load={loading.load} />
      </NearScreen>
    );
  }
  const ask = (event: MouseEvent): void => {
    // The image may be a link's label.
    event.preventDefault();
    event.stopPropagation();
    setAsked(true);
  };
  return (
    <button
      type="button"
      title={props.src}
      onClick={ask}
      className={cn(MARKDOWN_IMAGE_NOTICE_CLASS, MARKDOWN_IMAGE_LOAD_CLASS)}
    >
      <ImageIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">Load {label}</span>
    </button>
  );
}

/** Mounts its children once they come near the screen, and keeps them. */
function NearScreen({ label, children }: { label: string; children: ReactNode }): ReactElement {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  return <span ref={ref}>{near ? children : <Notice label={label} icon="idle" />}</span>;
}

type Fetched = { url: string } | { error: string } | null;

function LoadedImage({
  load,
  src,
  alt,
  ...props
}: ImageProps & { src: string; load: LoadImage }): ReactElement {
  const fetched = useImageUrl(load, src);
  const [undecodable, setUndecodable] = useState(false);
  const label = alt || src;
  if (undecodable) return <Notice label={label} icon="failed" title="This image cannot be shown" />;
  if (!fetched) return <Notice label={label} icon="loading" />;
  if ("error" in fetched) return <Notice label={label} icon="failed" title={fetched.error} />;
  return (
    <img
      {...props}
      src={fetched.url}
      alt={alt ?? ""}
      onError={() => setUndecodable(true)}
      className={MARKDOWN_IMAGE_CLASS}
    />
  );
}

function useImageUrl(load: LoadImage, src: string): Fetched {
  const [fetched, setFetched] = useState<Fetched>(null);
  useEffect(() => {
    let current = true;
    let url: string | null = null;
    setFetched(null);
    load(src).then(
      (blob) => {
        if (!current) return;
        url = URL.createObjectURL(blob);
        setFetched({ url });
      },
      (error: unknown) => {
        if (!current) return;
        setFetched({ error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [load, src]);
  return fetched;
}

const NOTICE_ICONS = { idle: ImageIcon, loading: Loader2Icon, failed: ImageOffIcon } as const;

/** Stands in for an image; `title` says why it failed. */
function Notice({
  label,
  icon,
  title,
}: {
  label: string;
  icon: keyof typeof NOTICE_ICONS;
  title?: string;
}): ReactElement {
  const Icon = NOTICE_ICONS[icon];
  return (
    <span
      title={title}
      aria-busy={icon === "loading" || undefined}
      className={MARKDOWN_IMAGE_NOTICE_CLASS}
    >
      <Icon
        aria-hidden
        className={cn("size-3.5 shrink-0", icon === "loading" && "motion-safe:animate-spin")}
      />
      <span className="truncate">{label}</span>
      {title && <span className="sr-only">{title}</span>}
    </span>
  );
}
