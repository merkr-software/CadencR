import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { toast } from "@/lib/toast";
import { documentErrorMessage, type ZoomableViewer } from "../DocumentChrome";
import { loadOfficeFonts } from "./office-fonts";
import { prepareOfficeBytes } from "./office-bytes";

/** The slice of every `@silurus/ooxml` viewer the preview drives. */
export interface OfficeViewer extends ZoomableViewer {
  load(source: ArrayBuffer): Promise<void>;
  destroy(): void;
  /** 1 = the document's real size. */
  getScale(): number;
}

export type OfficeViewerState =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready" };

/**
 * Readable messages for the library's stable error codes. Matched on `code`
 * rather than `instanceof` so this shared module doesn't import (and bundle)
 * any one format's engine.
 */
function knownErrorMessage(code: string | null, t: UiTranslator): string | undefined {
  switch (code) {
    case "encrypted":
    case "invalid-password":
      return t(
        "workspace.editor.useOfficeViewer.passwordProtected",
        "This file is password-protected",
      );
    case "unsupported-encryption":
      return t(
        "workspace.editor.useOfficeViewer.unsupportedEncryption",
        "This file uses an encryption Cadencr can't open",
      );
    case "legacy-binary-format":
      return t(
        "workspace.editor.useOfficeViewer.legacyFormat",
        "Legacy .doc / .xls / .ppt files can't be previewed",
      );
    case "not-ooxml":
      return t(
        "workspace.editor.useOfficeViewer.invalidDocument",
        "This file isn't a valid Office document — it may be corrupt",
      );
    case "ooxml-resource-limit":
      return t("workspace.editor.useOfficeViewer.tooLarge", "This file is too large to preview");
    case "ooxml-decoded-image-limit":
      return t(
        "workspace.editor.useOfficeViewer.imagesTooLarge",
        "This file's images are too large to preview",
      );
    default:
      return undefined;
  }
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof Error) || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

export function officeErrorMessage(error: unknown, fallback: string, t: UiTranslator): string {
  const code = errorCode(error);
  const known = knownErrorMessage(code, t);
  return known ?? documentErrorMessage(error, fallback);
}

/**
 * Mount an ooxml viewer in the returned container and load `data` into it,
 * tracking its zoom for the status bar. `create` must be stable (it runs once
 * per document) and wire `onScaleChange` into the viewer's options; the
 * viewer is destroyed when `data` changes or the component unmounts.
 *
 * The viewer gets a copy of the bytes — the cached query buffer must stay
 * intact for the next mount, whatever the library does with its input —
 * checked and normalized first (see `office-bytes.ts`).
 *
 * `viewer` is for effects and callbacks only: never pass it as a prop. The
 * xlsx one holds the page's `window`, and React's development build reads
 * through the props that changed. With an agent visual on the page, that
 * reaches a frame of another origin, throws inside the commit and freezes the
 * app. Children get `state` and `zoomControls` instead, for every format.
 */
export function useOfficeViewer<V extends OfficeViewer>(
  data: ArrayBuffer,
  create: (container: HTMLElement, onScaleChange: (scale: number) => void) => V,
): {
  containerRef: RefObject<HTMLDivElement | null>;
  state: OfficeViewerState;
  viewer: V | null;
  zoomControls: ZoomableViewer | null;
  scale: number | null;
} {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<OfficeViewerState>({ status: "loading" });
  const [viewer, setViewer] = useState<V | null>(null);
  const [scale, setScale] = useState<number | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    let cancelled = false;
    setState({ status: "loading" });
    setViewer(null);
    const created = create(container, setScale);
    loadOfficeFonts()
      .then(() => created.load(prepareOfficeBytes(data)))
      .then(() => {
        if (cancelled) return;
        setState({ status: "ready" });
        setViewer(created);
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: "error", error });
      });
    return () => {
      cancelled = true;
      created.destroy();
    };
  }, [create, data]);

  const zoomControls = useMemo<ZoomableViewer | null>(
    () =>
      viewer && {
        zoomIn: () => viewer.zoomIn(),
        zoomOut: () => viewer.zoomOut(),
        fitWidth: () => viewer.fitWidth(),
        fitPage: () => viewer.fitPage(),
      },
    [viewer],
  );
  useFitScaleSync(viewer, containerRef, setScale);
  return { containerRef, state, viewer, zoomControls, scale };
}

/**
 * `onError` handler for failures after the first paint (a page or slide that
 * fails while scrolling): the rest of the document stays usable, so it's a
 * toast rather than replacing the view. One toast per document.
 */
export function reportLateRenderError(toastId: string, failure: () => string) {
  return (error: Error): void => {
    toast.error(officeErrorMessage(error, failure(), translateUi), { id: toastId });
  };
}

/**
 * Keeps the status bar's zoom (1 = the document's real size) in step with
 * the viewer. `onScaleChange` covers user zooms, but the automatic
 * fit-to-width the viewers apply after loading and on every resize doesn't
 * report through it, so the scale is also re-read a frame after either.
 */
function useFitScaleSync(
  viewer: OfficeViewer | null,
  containerRef: RefObject<HTMLDivElement | null>,
  setScale: (scale: number) => void,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!viewer || !container) return undefined;
    let frame = requestAnimationFrame(() => setScale(viewer.getScale()));
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setScale(viewer.getScale()));
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [containerRef, setScale, viewer]);
}
