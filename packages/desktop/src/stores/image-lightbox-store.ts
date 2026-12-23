import { create } from "zustand";
import { trackFeature } from "@/lib/feature-usage";

/**
 * The single open image viewer, owned globally rather than per call site.
 *
 * Stream rows are virtualized, so an overlay portalled from inside a message
 * bubble dies the moment Virtuoso recycles that row. Hoisting the state here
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
   * Fetches an image the caller does not hold yet (a gallery image still
   * downloading when the viewer opens): it shows as loading, then as the Blob
   * resolved, owned like `blob`. A failed load leaves it unavailable.
   */
  load?: () => Promise<Blob>;
  /** Set by the viewer while `load` runs. */
  loading?: boolean;
  alt: string;
  /** What the header names the image by; its file name when absent. */
  title?: string;
  fileName?: string;
  mediaType?: string;
}

interface ImageLightboxState {
  open: boolean;
  images: LightboxImage[];
  index: number;
  openLightbox: (images: LightboxImage[], index?: number) => void;
  close: () => void;
  setIndex: (index: number) => void;
  /** Move by `delta`, wrapping around the ends. */
  step: (delta: number) => void;
}

let ownedObjectUrls: string[] = [];
/** Bumped on every open and close, so a load landing after either is dropped. */
let generation = 0;

function revokeOwnedObjectUrls(): void {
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

function retainImageBlobs(images: LightboxImage[]): LightboxImage[] {
  revokeOwnedObjectUrls();
  return images.map(({ blob, load, ...image }) => {
    if (blob) return { ...image, src: ownedUrl(blob) };
    return load && !image.src ? { ...image, loading: true } : image;
  });
}

export const useImageLightboxStore = create<ImageLightboxState>((set, get) => {
  /** A pending image's load settled: show its bytes, or show it unavailable. */
  const settle = (opened: number, id: string, blob: Blob | null) => {
    if (opened !== generation) return;
    const src = blob ? ownedUrl(blob) : null;
    set(({ images }) => ({
      images: images.map((image) => (image.id === id ? { ...image, src, loading: false } : image)),
    }));
  };
  return {
    open: false,
    images: [],
    index: 0,
    openLightbox: (images, index = 0) => {
      if (images.length === 0) return;
      generation += 1;
      const opened = generation;
      const retained = retainImageBlobs(images);
      set({
        open: true,
        images: retained,
        index: Math.min(Math.max(index, 0), retained.length - 1),
      });
      for (const image of images) {
        if (image.blob || image.src || !image.load) continue;
        // The failure is what the viewer shows: this image, unavailable.
        image.load().then(
          (blob) => settle(opened, image.id, blob),
          () => settle(opened, image.id, null),
        );
      }
    },
    close: () => {
      generation += 1;
      revokeOwnedObjectUrls();
      set({ open: false, images: [], index: 0 });
    },
    setIndex: (index) => set({ index }),
    step: (delta) => {
      const { images, index } = get();
      if (images.length < 2) return;
      set({ index: (index + delta + images.length) % images.length });
    },
  };
});

/** Open the viewer from anywhere without subscribing to it. */
export function openImageLightbox(images: LightboxImage[], index = 0): void {
  trackFeature("image_viewer");
  useImageLightboxStore.getState().openLightbox(images, index);
}
