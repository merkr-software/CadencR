import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { uiI18n } from "@/lib/i18n/ui";
import frFR from "@/lib/i18n/catalogs/fr-FR.json";
import {
  openImageLightbox,
  useImageLightboxStore,
  type LightboxImage,
} from "@/stores/image-lightbox-store";
import { ImageLightboxHost } from "./ImageLightbox";

vi.mock("@/lib/browser-suppression", () => ({ useSuppressBrowserView: () => undefined }));

function image(id: string, src: string | null = `blob:${id}`) {
  return { id, src, alt: `Attached image ${id}`, mediaType: "image/png" };
}

afterEach(() => {
  act(() => useImageLightboxStore.setState({ open: false, images: [], index: 0 }));
});

describe("ImageLightboxHost", () => {
  it("renders nothing until an image is opened", () => {
    render(<ImageLightboxHost />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the selected image centred with its zoom controls", () => {
    render(<ImageLightboxHost />);

    act(() => openImageLightbox([image("a"), image("b")], 1));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByAltText("Attached image b")).toHaveAttribute("src", "blob:b");
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
  });

  it("updates fallback image names in the open viewer and preserves supplied alt text", async () => {
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([{ ...image("a"), alt: "" }, image("b")]));

    const dialog = screen.getByRole("dialog", { name: "image" });
    expect(screen.getByRole("img", { name: "image" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show image" })).toBeVisible();

    uiI18n.addResourceBundle("fr", "ui", {
      conversation: { stream: { markdownImage: { image: "illustration" } } },
    });
    try {
      await act(() => uiI18n.changeLanguage("fr"));
      expect(screen.getByRole("dialog", { name: "illustration" })).toBe(dialog);
      expect(screen.getByRole("img", { name: "illustration" })).toBeInTheDocument();
      const show = frFR.ui.conversation.stream.lightboxRail.show;
      expect(
        screen.getByRole("button", { name: show.replace("{{image}}", "illustration") }),
      ).toBeVisible();
      expect(
        screen.getByRole("button", { name: show.replace("{{image}}", "Attached image b") }),
      ).toBeVisible();
    } finally {
      await act(() => uiI18n.changeLanguage("en"));
      uiI18n.removeResourceBundle("fr", "ui");
    }
  });

  it("steps between images with the arrow keys, wrapping at the ends", async () => {
    const user = userEvent.setup();
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("a"), image("b")], 0));

    await user.keyboard("{ArrowRight}");
    expect(useImageLightboxStore.getState().index).toBe(1);

    await user.keyboard("{ArrowRight}");
    expect(useImageLightboxStore.getState().index).toBe(0);

    await user.keyboard("{ArrowLeft}");
    expect(useImageLightboxStore.getState().index).toBe(1);
  });

  it("zooms with the keyboard and resets back to fit", async () => {
    const user = userEvent.setup();
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("a")], 0));

    await user.keyboard("+");
    expect(screen.getByText("150%")).toBeInTheDocument();

    await user.keyboard("0");
    expect(screen.getByText("100%")).toBeInTheDocument();
  });

  describe("gestures", () => {
    /** Opens one image laid out at 100,50, 400×300, in a surface at the window's corner. */
    function openLaidOut(): HTMLElement {
      render(<ImageLightboxHost />);
      act(() => openImageLightbox([image("a")], 0));
      const shown = screen.getByAltText("Attached image a");
      const layout = { offsetLeft: 100, offsetTop: 50, offsetWidth: 400, offsetHeight: 300 };
      for (const [name, value] of Object.entries(layout)) {
        Object.defineProperty(shown, name, { configurable: true, value });
      }
      return shown;
    }
    /** A native wheel event; happy-dom drops the mouse fields of its init. */
    function wheelEvent(init: WheelEventInit): WheelEvent {
      const event = new WheelEvent("wheel", { cancelable: true, bubbles: true, ...init });
      for (const name of ["ctrlKey", "clientX", "clientY"] as const) {
        Object.defineProperty(event, name, { value: init[name] ?? event[name] });
      }
      return event;
    }
    function wheel(target: HTMLElement, init: WheelEventInit): WheelEvent {
      const event = wheelEvent(init);
      act(() => void target.dispatchEvent(event));
      return event;
    }
    function view(shown: HTMLElement): { x: number; y: number; scale: number } {
      const [x, y, , scale] = [...shown.style.transform.matchAll(/-?[\d.]+(?=px|\)|,)/g)].map(
        (match) => Number(match[0]),
      );
      return { x, y, scale };
    }
    /** Where the image's point `fx`,`fy` (from its centre at 300,200) shows. */
    function shownAt(shown: HTMLElement, fx: number, fy: number) {
      const { x, y, scale } = view(shown);
      return { x: 300 + x + fx * scale, y: 200 + y + fy * scale };
    }

    it("zooms around the pointer on a pinch, and stops the page zooming with it", () => {
      const shown = openLaidOut();
      const event = wheel(shown, { deltaY: -30, ctrlKey: true, clientX: 420, clientY: 120 });
      expect(event.defaultPrevented).toBe(true);
      expect(view(shown).scale).toBeCloseTo(Math.exp(0.3), 3);
      expect(shownAt(shown, 120, -80).x).toBeCloseTo(420, 1);
      expect(shownAt(shown, 120, -80).y).toBeCloseTo(120, 1);
      expect(shown.style.transition).toBe("none");
    });

    it("keeps every event of a pinch that comes before a render", () => {
      const shown = openLaidOut();
      act(() => {
        for (let i = 0; i < 3; i++) {
          shown.dispatchEvent(
            wheelEvent({ deltaY: -10, ctrlKey: true, clientX: 300, clientY: 200 }),
          );
        }
      });
      expect(view(shown).scale).toBeCloseTo(Math.exp(0.3), 3);
    });

    it("moves the magnified image on a two-finger scroll, up to its edge", () => {
      const shown = openLaidOut();
      wheel(shown, { deltaX: 20, deltaY: 20 });
      expect(view(shown)).toEqual({ x: 0, y: 0, scale: 1 });

      fireEvent.click(shown, { clientX: 300, clientY: 200 });
      expect(view(shown)).toEqual({ x: 0, y: 0, scale: 2 });
      wheel(shown, { deltaX: 30, deltaY: -20 });
      expect(view(shown)).toEqual({ x: -30, y: 20, scale: 2 });
      wheel(shown, { deltaX: 900, deltaY: 0 });
      expect(view(shown)).toEqual({ x: -200, y: 20, scale: 2 });
    });

    it("zooms into the clicked point, then back to fit", () => {
      const shown = openLaidOut();
      fireEvent.click(shown, { clientX: 150, clientY: 80 });
      expect(shownAt(shown, -150, -120)).toEqual({ x: 150, y: 80 });
      fireEvent.click(shown, { clientX: 150, clientY: 80 });
      expect(view(shown)).toEqual({ x: 0, y: 0, scale: 1 });
    });
  });

  it("hides the navigation affordances for a single image", () => {
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("a")], 0));

    expect(screen.queryByRole("button", { name: /Next image/ })).toBeNull();
    expect(screen.queryByText("1 of 1")).toBeNull();
  });

  it("closes on the toolbar button", async () => {
    const user = userEvent.setup();
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("a")], 0));

    await user.click(screen.getByRole("button", { name: "Close (Esc)" }));

    expect(useImageLightboxStore.getState().open).toBe(false);
  });

  it("shows an image still loading as such, then once it arrives", async () => {
    const createObjectURL = vi.fn(() => "blob:late");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    let finish: (blob: Blob) => void = () => {};
    const load = () =>
      new Promise<Blob>((resolve) => {
        finish = resolve;
      });
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("a"), { ...image("b", null), load }], 1));

    expect(screen.getByRole("status", { name: "Loading image" })).toBeInTheDocument();
    expect(screen.queryByText(/no longer held in memory/)).toBeNull();
    await act(async () => finish(new Blob(["b"], { type: "image/png" })));
    expect(screen.getByAltText("Attached image b")).toHaveAttribute("src", "blob:late");
  });

  it("shows an image whose load failed as unavailable", async () => {
    render(<ImageLightboxHost />);
    await act(async () =>
      openImageLightbox([{ ...image("a", null), load: () => Promise.reject(new Error("502")) }]),
    );
    expect(screen.queryByRole("status", { name: "Loading image" })).toBeNull();
    // The reason it gave, not the generic "no longer held in memory".
    expect(screen.getByText("502")).toBeInTheDocument();
  });

  it("runs the arrows through the images around those opened, once listed", async () => {
    let list: (around: { before: LightboxImage[]; after: LightboxImage[] }) => void = () => {};
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("b")], 0, () => new Promise((resolve) => (list = resolve))));
    // The clicked image shows without waiting for the others.
    expect(screen.getByAltText("Attached image b")).toHaveAttribute("src", "blob:b");
    expect(screen.queryByRole("button", { name: /Next image/ })).toBeNull();

    await act(async () => list({ before: [image("a")], after: [image("c")] }));
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByAltText("Attached image a")).toBeInTheDocument();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByAltText("Attached image c")).toBeInTheDocument();
  });

  it("explains an unresolvable payload and disables the actions that need it", () => {
    render(<ImageLightboxHost />);
    act(() => openImageLightbox([image("a", null)], 0));

    expect(screen.getByText(/no longer held in memory/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy image" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save image" })).toBeDisabled();
  });
});
