import { create } from "zustand";
import { toast } from "@/lib/toast";
import { apiErrorMessage } from "@/lib/api-errors";
import { trackFeature } from "@/lib/feature-usage";
import { translateUi } from "@/lib/i18n/ui";

/**
 * The single open image viewer, owned globally rather than per call site.
 *
 * Stream rows are virtualized, so an overlay portalled from inside a message
 * bubble dies the moment that row scrolls away. Hoisting the state here
 * lets `ImageLightboxHost` mount once next to the other root overlays, and lets
 * openers fire from anywhere — including outside React — through `getState()`.
 * Only the host subscribes, so opening the viewer re-renders nothing else.
 */
export interface LightboxImage {
  /** Stable identity for the React key and the thumbnail rail. */
  id: string;
  /** Blob or data URL. `null` when the payload is no longer resolvable. */
  src: string | null;
  /**
   * Optional Blob owned by the caller (e.g. a virtualized chat row whose own
   * object URL is revoked on unmount). When supplied, the store mints its own
   * object URL for the lifetime of the open viewer and revokes it on close.
   */
  blob?: Blob;
  /**
   * Fetches an image the caller does not hold yet, once the reader gets near
   * it or its thumbnail shows: it shows as loading, then as the Blob resolved,
   * owned like `blob`. A failed load leaves it unavailable until the reader
   * comes back to it, which tries again.
   */
  load?: () => Promise<Blob>;
  /** Set by the viewer until `load` settles. */
  loading?: boolean;
  /** Set by the viewer: why `load` failed. */
  error?: string;
  alt: string;
  /** What the header names the image by; its file name when absent. */
  title?: string;
  fileName?: string;
  mediaType?: string;
}

/** The images around those opened, in reading order. */
export interface LightboxSurroundings {
  before: LightboxImage[];
  after: LightboxImage[];
}

interface ImageLightboxState {
  open: boolean;
  images: LightboxImage[];
  index: number;
  /** The images around those opened are being listed. */
  expanding: boolean;
  openLightbox: (
    images: LightboxImage[],
    index?: number,
    surroundings?: () => Promise<LightboxSurroundings>,
  ) => void;
  close: () => void;
  setIndex: (index: number) => void;
  /** Move by `delta`, wrapping around the ends. */
  step: (delta: number) => void;
  /**
   * The thumbnail of an image shows: it loads in its turn if not held yet. The
   * function returned gives its turn up, for when the thumbnail leaves first.
   */
  reveal: (id: string) => () => void;
}

/** Thumbnails loading at once: scrolling the rail must not hold back the image shown. */
const THUMBNAIL_LOADS = 3;

interface ThumbnailQueue {
  waiting: Set<string>;
  running: number;
}

const emptyQueue = (): ThumbnailQueue => ({ waiting: new Set(), running: 0 });

let ownedObjectUrls: string[] = [];
/** Images loading or loaded since the viewer opened. */
let requested = new Set<string>();
let thumbnails = emptyQueue();
/** Bumped on every open and close, so a load landing after either is dropped. */
let generation = 0;

function releaseImages(): void {
  generation += 1;
  requested = new Set();
  thumbnails = emptyQueue();
  for (const url of ownedObjectUrls) {
    URL.revokeObjectURL(url);
  }
  ownedObjectUrls = [];
}

function ownedUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  ownedObjectUrls.push(url);
  return url;
}

function retain({ blob, ...image }: LightboxImage): LightboxImage {
  if (blob) return { ...image, src: ownedUrl(blob) };
  return image.load && !image.src ? { ...image, loading: true } : image;
}

export const useImageLightboxStore = create<ImageLightboxState>((set, get) => {
  const patch = (id: string, change: Partial<LightboxImage>): void => {
    set(({ images }) => ({
      images: images.map((image) => (image.id === id ? { ...image, ...change } : image)),
    }));
  };
  /** Starts loading an image not held yet; `null` when there is nothing to start. */
  const request = (id: string): Promise<void> | null => {
    const image = get().images.find((candidate) => candidate.id === id);
    if (!image?.load || image.src || requested.has(id)) return null;
    requested.add(id);
    // Tried again after a failure.
    if (!image.loading) patch(id, { loading: true, error: undefined });
    const opened = generation;
    return image.load().then(
      (blob) => {
        if (opened === generation) patch(id, { src: ownedUrl(blob), loading: false });
      },
      // The failure is what the viewer shows: this image, unavailable.
      (error: unknown) => {
        if (opened !== generation) return;
        requested.delete(id);
        patch(id, { error: apiErrorMessage(error, ""), loading: false });
      },
    );
  };
  const loadThumbnails = (queue: ThumbnailQueue): void => {
    for (const id of queue.waiting) {
      if (queue !== thumbnails || queue.running >= THUMBNAIL_LOADS) return;
      queue.waiting.delete(id);
      const loading = request(id);
      if (!loading) continue;
      queue.running += 1;
      void loading.then(() => {
        queue.running -= 1;
        loadThumbnails(queue);
      });
    }
  };
  const reveal = (id: string): (() => void) => {
    const queue = thumbnails;
    queue.waiting.add(id);
    loadThumbnails(queue);
    return () => void queue.waiting.delete(id);
  };
  /** Shows an image and has its neighbours ready for the next arrow. */
  const show = (index: number): void => {
    set({ index });
    const { images } = get();
    for (const delta of [0, 1, -1]) {
      const image = images[(index + delta + images.length) % images.length];
      if (image) void request(image.id);
    }
  };
  const expand = async (surroundings: () => Promise<LightboxSurroundings>): Promise<void> => {
    const opened = generation;
    try {
      const { before, after } = await surroundings();
      if (opened !== generation) return;
      const { images, index } = get();
      set({
        images: [...before.map(retain), ...images, ...after.map(retain)],
        expanding: false,
      });
      show(index + before.length);
    } catch (error) {
      if (opened !== generation) return;
      set({ expanding: false });
      const message = translateUi(
        "conversation.stream.imageLightbox.couldNotListImages",
        "Could not list the conversation's other images",
      );
      toast.error(message, { description: apiErrorMessage(error, message) });
    }
  };
  return {
    open: false,
    images: [],
    index: 0,
    expanding: false,
    openLightbox: (images, index = 0, surroundings) => {
      if (images.length === 0) return;
      releaseImages();
      set({ open: true, images: images.map(retain), expanding: surroundings !== undefined });
      show(Math.min(Math.max(index, 0), images.length - 1));
      if (surroundings) void expand(surroundings);
    },
    close: () => {
      releaseImages();
      set({ open: false, images: [], index: 0, expanding: false });
    },
    setIndex: show,
    step: (delta) => {
      const { images, index } = get();
      if (images.length < 2) return;
      show((index + delta + images.length) % images.length);
    },
    reveal,
  };
});

/**
 * Open the viewer from anywhere without subscribing to it. `surroundings`
 * lists the images around those given, which show meanwhile.
 */
export function openImageLightbox(
  images: LightboxImage[],
  index = 0,
  surroundings?: () => Promise<LightboxSurroundings>,
): void {
  trackFeature("image_viewer");
  useImageLightboxStore.getState().openLightbox(images, index, surroundings);
}
