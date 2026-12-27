import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

/**
 * Zoom and pan for the lightbox canvas.
 *
 * Scale 1 means "fit the viewport" (the image is laid out with `object-contain`
 * and CSS-transformed from there), so the zoom ladder is relative to the fit
 * size rather than to natural pixels.
 */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;
const ZOOM_STEP = 1.5;
const CLICK_ZOOM = 2;
const PINCH_SENSITIVITY = 0.01;
/** A mouse wheel's notch is worth many pinch events: capped, it stays one step. */
const MAX_PINCH_DELTA = 40;
/** A few pixels of travel is a click, not a drag. */
const DRAG_SLOP_PX = 3;

interface Point {
  x: number;
  y: number;
}

interface View {
  scale: number;
  /** How far the image's centre sits from where it is laid out. */
  offset: Point;
  /** Whether the view eases to its place: a button's step does, a gesture tracks the input. */
  eased: boolean;
}

const FIT: View = { scale: MIN_ZOOM, offset: { x: 0, y: 0 }, eased: false };

/** The image as laid out, before its transform, in client coordinates. */
interface LaidOutImage {
  center: Point;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Keeps the magnified image over the whole box it had at fit: a drag cannot
 * lose it, and any point of it can still be zoomed into in place.
 */
function clampOffset({ x, y }: Point, scale: number, image: LaidOutImage): Point {
  const limitX = (image.width * (scale - 1)) / 2;
  const limitY = (image.height * (scale - 1)) / 2;
  return { x: clamp(x, -limitX, limitX), y: clamp(y, -limitY, limitY) };
}

export interface LightboxZoom {
  scale: number;
  offset: Point;
  eased: boolean;
  /** True once the image is magnified: drives the grab cursor and panning. */
  zoomed: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  /**
   * Click handler for the image: toggles between fit and a comfortable 2×
   * around the clicked point, but ignores the click that ends a pan drag.
   */
  onClick: (event: ReactMouseEvent) => void;
  onPointerDown: (event: ReactPointerEvent) => void;
  onPointerMove: (event: ReactPointerEvent) => void;
  onPointerUp: (event: ReactPointerEvent) => void;
  panning: boolean;
}

interface ViewControls {
  view: View;
  /** Zooms around `anchor`, a client point; around the middle of the view without one. */
  zoomAt: (factor: number, options: { anchor?: Point; eased: boolean }) => void;
  panBy: (dx: number, dy: number) => void;
  reset: () => void;
  isZoomed: () => boolean;
}

function useView(
  resetKey: string | number,
  surfaceRef: RefObject<HTMLElement | null>,
  imageRef: RefObject<HTMLImageElement | null>,
): ViewControls {
  const [view, setView] = useState(FIT);
  // The view as of the last input, not the last render: several wheel events
  // can come before React renders the first.
  const viewRef = useRef(view);
  const show = useCallback((next: View): void => {
    viewRef.current = next;
    setView(next);
  }, []);

  // Switching images (or reopening) always starts from fit.
  useEffect(() => show(FIT), [resetKey, show]);

  /** Read from layout offsets: the image's own rectangle moves with its transform. */
  const measure = useCallback((): LaidOutImage | null => {
    const surface = surfaceRef.current?.getBoundingClientRect();
    const image = imageRef.current;
    if (!surface || !image) return null;
    const { offsetLeft, offsetTop, offsetWidth: width, offsetHeight: height } = image;
    const center = {
      x: surface.left + offsetLeft + width / 2,
      y: surface.top + offsetTop + height / 2,
    };
    return { center, width, height };
  }, [imageRef, surfaceRef]);

  const zoomAt = useCallback(
    (factor: number, { anchor, eased }: { anchor?: Point; eased: boolean }): void => {
      const image = measure();
      if (!image) return;
      const { scale, offset } = viewRef.current;
      const next = clamp(scale * factor, MIN_ZOOM, MAX_ZOOM);
      // The anchor from the image's centre: what is under it must stay there.
      const from = anchor
        ? { x: anchor.x - image.center.x, y: anchor.y - image.center.y }
        : { x: 0, y: 0 };
      const ratio = next / scale;
      const moved = {
        x: from.x - (from.x - offset.x) * ratio,
        y: from.y - (from.y - offset.y) * ratio,
      };
      show({ scale: next, offset: clampOffset(moved, next, image), eased });
    },
    [measure, show],
  );
  const panBy = useCallback(
    (dx: number, dy: number): void => {
      const { scale, offset } = viewRef.current;
      if (scale <= MIN_ZOOM) return;
      const image = measure();
      if (!image) return;
      const moved = clampOffset({ x: offset.x + dx, y: offset.y + dy }, scale, image);
      show({ scale, offset: moved, eased: false });
    },
    [measure, show],
  );
  const reset = useCallback(() => show({ ...FIT, eased: true }), [show]);
  const isZoomed = useCallback(() => viewRef.current.scale > MIN_ZOOM, []);
  return useMemo(
    () => ({ view, zoomAt, panBy, reset, isZoomed }),
    [isZoomed, panBy, reset, view, zoomAt],
  );
}

/**
 * Trackpad and wheel, on `window` in the capture phase: a pinch (which arrives
 * as a `ctrl`-modified wheel) or Cmd/Ctrl + wheel zooms around the pointer, a
 * two-finger scroll moves the magnified image.
 *
 * Two listeners have to be beaten to the event. React registers `wheel`
 * passively at its root, so an `onWheel` prop could never `preventDefault()`:
 * a trackpad pinch would zoom the image *and* the whole Electron page. And the
 * dialog's scroll lock (`react-remove-scroll`, via Radix) captures `wheel` on
 * `document` and cancels it, so a listener on the surface itself never fires at
 * all. Capture order runs window before document, so this sees the event first
 * and filters it to the surface by hit-testing the target.
 */
function useWheelGestures(
  surfaceRef: RefObject<HTMLElement | null>,
  { zoomAt, panBy }: Pick<ViewControls, "zoomAt" | "panBy">,
): void {
  useEffect(() => {
    const onWheel = (event: WheelEvent): void => {
      const surface = surfaceRef.current;
      if (!surface || !(event.target instanceof Node) || !surface.contains(event.target)) return;
      event.preventDefault();
      if (!event.ctrlKey && !event.metaKey) {
        panBy(-event.deltaX, -event.deltaY);
        return;
      }
      const delta = clamp(event.deltaY, -MAX_PINCH_DELTA, MAX_PINCH_DELTA);
      const anchor = { x: event.clientX, y: event.clientY };
      zoomAt(Math.exp(-delta * PINCH_SENSITIVITY), { anchor, eased: false });
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => window.removeEventListener("wheel", onWheel, { capture: true });
  }, [panBy, surfaceRef, zoomAt]);
}

/** Drag-to-pan, active only once the image is magnified past its fit size. */
function useDrag(
  resetKey: string | number,
  { panBy, isZoomed }: Pick<ViewControls, "panBy" | "isZoomed">,
) {
  const [panning, setPanning] = useState(false);
  const drag = useRef<{ start: Point; last: Point } | null>(null);
  const dragged = useRef(false);

  useEffect(() => {
    drag.current = null;
    setPanning(false);
  }, [resetKey]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent) => {
      dragged.current = false;
      if (!isZoomed() || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const start = { x: event.clientX, y: event.clientY };
      drag.current = { start, last: start };
      setPanning(true);
    },
    [isZoomed],
  );
  const onPointerMove = useCallback(
    (event: ReactPointerEvent) => {
      if (!drag.current) return;
      const { start, last } = drag.current;
      const to = { x: event.clientX, y: event.clientY };
      if (Math.max(Math.abs(to.x - start.x), Math.abs(to.y - start.y)) > DRAG_SLOP_PX) {
        dragged.current = true;
      }
      drag.current.last = to;
      panBy(to.x - last.x, to.y - last.y);
    },
    [panBy],
  );
  const onPointerUp = useCallback((event: ReactPointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);
  return { panning, dragged, onPointerDown, onPointerMove, onPointerUp };
}

/**
 * @param surfaceRef the element the gestures belong to; positioned, so the
 * image's layout offsets are relative to it.
 */
export function useLightboxZoom(
  resetKey: string | number,
  surfaceRef: RefObject<HTMLElement | null>,
  imageRef: RefObject<HTMLImageElement | null>,
): LightboxZoom {
  const { view, zoomAt, panBy, reset, isZoomed } = useView(resetKey, surfaceRef, imageRef);
  useWheelGestures(surfaceRef, { zoomAt, panBy });
  const { panning, dragged, onPointerDown, onPointerMove, onPointerUp } = useDrag(resetKey, {
    panBy,
    isZoomed,
  });

  const zoomIn = useCallback(() => zoomAt(ZOOM_STEP, { eased: true }), [zoomAt]);
  const zoomOut = useCallback(() => zoomAt(1 / ZOOM_STEP, { eased: true }), [zoomAt]);
  // A pan ends with a click on the image. Without the guard the drag that just
  // positioned the photo would immediately snap it back to fit.
  const onClick = useCallback(
    (event: ReactMouseEvent) => {
      if (dragged.current) dragged.current = false;
      else if (isZoomed()) reset();
      else zoomAt(CLICK_ZOOM, { anchor: { x: event.clientX, y: event.clientY }, eased: true });
    },
    [dragged, isZoomed, reset, zoomAt],
  );

  return useMemo(
    () => ({
      ...view,
      zoomed: view.scale > MIN_ZOOM,
      zoomIn,
      zoomOut,
      reset,
      onClick,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      panning,
    }),
    [onClick, onPointerDown, onPointerMove, onPointerUp, panning, reset, view, zoomIn, zoomOut],
  );
}
