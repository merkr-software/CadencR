/**
 * React's development build walks the props that changed, three objects deep,
 * to describe each render in the browser's performance tracks. The xlsx viewer
 * holds the page's `window`, whose first frame can be an agent visual of
 * another origin: reading it throws inside the commit and freezes the app. The
 * fake gives that field to all three formats, which share the same hook.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DocxDocumentView from "./DocxDocumentView";
import PptxDocumentView from "./PptxDocumentView";
import type { DocumentRendererProps } from "./types";
import XlsxDocumentView from "./XlsxDocumentView";

const { FakeViewer, calls, reset } = vi.hoisted(() => {
  // React decides at import whether it describes renders, and Vitest's console
  // lacks the method it looks for.
  console.timeStamp ??= () => undefined;

  const calls: string[] = [];
  let created = 0;
  const refuse = (): never => {
    throw new DOMException("Blocked a frame from accessing a cross-origin frame.", "SecurityError");
  };
  const crossOriginFrame = new Proxy({}, { get: refuse, has: refuse });

  class FakeViewer {
    hostWindow = { 0: crossOriginFrame };
    sheetNames = ["Sheet 1"];
    sheetIndex = 0;
    slideCount = 3;
    topVisibleSlide = 0;
    private readonly id = ++created;

    // On the prototype and reading `this`, like the library's own methods.
    private record(call: string): void {
      calls.push(`${this.id}:${call}`);
    }
    load(): Promise<void> {
      return Promise.resolve();
    }
    getScale(): number {
      return 1;
    }
    destroy(): void {
      this.record("destroy");
    }
    zoomIn(): void {
      this.record("zoomIn");
    }
    zoomOut(): void {
      this.record("zoomOut");
    }
    fitWidth(): void {
      this.record("fitWidth");
    }
    fitPage(): void {
      this.record("fitPage");
    }
  }
  const reset = (): void => {
    calls.length = 0;
    created = 0;
  };
  return { FakeViewer, calls, reset };
});

vi.mock("@silurus/ooxml/docx", () => ({ DocxScrollViewer: FakeViewer }));
vi.mock("@silurus/ooxml/pptx", () => ({ PptxScrollViewer: FakeViewer }));
vi.mock("@silurus/ooxml/xlsx", () => ({ XlsxViewer: FakeViewer }));
vi.mock("./office/office-fonts", () => ({ loadOfficeFonts: () => Promise.resolve() }));
vi.mock("./office/office-bytes", () => ({ prepareOfficeBytes: (data: ArrayBuffer) => data }));

const VIEWS: [string, ComponentType<DocumentRendererProps>, string, string][] = [
  ["docx", DocxDocumentView, "Fit width", "fitWidth"],
  ["pptx", PptxDocumentView, "Fit slide", "fitPage"],
  ["xlsx", XlsxDocumentView, "Fit width", "fitWidth"],
];

describe("Office previews next to a cross-origin frame", () => {
  beforeEach(reset);
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(VIEWS)("opens and zooms a .%s", async (extension, View, fitLabel, fitCall) => {
    const measure = vi.spyOn(performance, "measure");
    const props = { formulas: null, fileName: `report.${extension}` };
    const { rerender } = render(<View {...props} data={new ArrayBuffer(8)} />);
    await screen.findByRole("button", { name: "Zoom in" });
    await screen.findByText("100%");
    // Proof that React did describe the render this test is about.
    expect(measure.mock.calls.some(([name]) => name.includes("DocumentZoomControls"))).toBe(true);

    // The file changed on disk: a second viewer replaces the first.
    calls.length = 0;
    rerender(<View {...props} data={new ArrayBuffer(16)} />);
    expect(calls).toEqual(["1:destroy"]);
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();

    const zoomIn = await screen.findByRole("button", { name: "Zoom in" });
    calls.length = 0;
    fireEvent.click(zoomIn);
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: fitLabel }));
    expect(calls).toEqual(["2:zoomIn", "2:zoomOut", `2:${fitCall}`]);
  });
});
