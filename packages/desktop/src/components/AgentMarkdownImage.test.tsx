import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { AxiosError, AxiosHeaders } from "axios";
import { render } from "@/test-utils";
import { Markdown } from "@/components/Markdown";
import { useImageLightboxStore } from "@/stores/image-lightbox-store";
import { AgentImageScope, isLocalImageSource } from "./AgentMarkdownImage";

const mocks = vi.hoisted(() => ({
  customInstance: vi.fn(),
  createObjectURL: vi.fn(() => "blob:agent-image"),
  revokeObjectURL: vi.fn(),
}));

vi.mock("@/api/client", () => ({ customInstance: mocks.customInstance }));

beforeEach(() => {
  mocks.customInstance.mockReset();
  mocks.customInstance.mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: mocks.createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: mocks.revokeObjectURL,
  });
});

afterEach(() => {
  useImageLightboxStore.getState().close();
  useImageLightboxStore.setState({ open: false, images: [], index: 0 });
});

/** A service error as the client interceptor hands it on: body already decoded. */
function serviceError(status: number, code: string, error: string): AxiosError {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError(
    `Request failed with status code ${status}`,
    "ERR_BAD_REQUEST",
    config,
    null,
    {
      data: { error, code },
      status,
      statusText: "",
      headers: {},
      config,
    },
  );
}

function renderChat(markdown: string) {
  return render(
    <AgentImageScope featureId={7}>
      <Markdown content={markdown} />
    </AgentImageScope>,
  );
}

/** Every image decodes at this natural size (happy-dom decodes nothing). */
function stubNaturalSize(width: number, height: number): { restore: () => void } {
  const proto = HTMLImageElement.prototype;
  const widthDescriptor = Object.getOwnPropertyDescriptor(proto, "naturalWidth");
  const heightDescriptor = Object.getOwnPropertyDescriptor(proto, "naturalHeight");
  Object.defineProperty(proto, "naturalWidth", { configurable: true, get: () => width });
  Object.defineProperty(proto, "naturalHeight", { configurable: true, get: () => height });
  return {
    restore: () => {
      if (widthDescriptor) Object.defineProperty(proto, "naturalWidth", widthDescriptor);
      if (heightDescriptor) Object.defineProperty(proto, "naturalHeight", heightDescriptor);
    },
  };
}

function requestedSources(): unknown[] {
  return mocks.customInstance.mock.calls.map(([config]) => config.params?.src);
}

describe("agent chat images", () => {
  it("loads a screenshot posted by absolute path through the service, not off the page origin", async () => {
    // Over remote access `/tmp/…` would resolve against the service origin;
    // the element must only ever see the object URL.
    renderChat("QA done:\n\n![After the fix](/tmp/qa/after.png)");

    const image = await screen.findByAltText("After the fix");
    expect(image).toHaveAttribute("src", "blob:agent-image");
    expect(mocks.customInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/features/7/agent-image",
        params: { src: "/tmp/qa/after.png" },
        responseType: "blob",
      }),
    );
  });

  it("hands relative and percent-encoded sources to the service as the renderer received them", async () => {
    renderChat("![rel](docs/qa/shot.png)\n\n![spaced](</tmp/qa/my shot.png>)");

    await screen.findByAltText("rel");
    await screen.findByAltText("spaced");
    expect(requestedSources()).toEqual(
      expect.arrayContaining(["docs/qa/shot.png", "/tmp/qa/my%20shot.png"]),
    );
  });

  it("names a missing screenshot with the service's reason, and does not retry it", async () => {
    mocks.customInstance.mockRejectedValue(
      serviceError(404, "NOT_FOUND", "Not found: /tmp/qa/gone.png"),
    );

    renderChat("![Gone](/tmp/qa/gone.png)");

    const notice = await screen.findByTitle("Not found: /tmp/qa/gone.png");
    expect(notice).toHaveTextContent("Gone");
    expect(screen.queryByRole("img")).toBeNull();
    expect(mocks.customInstance).toHaveBeenCalledTimes(1);
  });

  it("retries once when the message showing the image was not persisted yet", async () => {
    mocks.customInstance
      .mockRejectedValueOnce(serviceError(403, "IMAGE_NOT_REFERENCED", "Not referenced"))
      .mockResolvedValueOnce(new Blob(["png"], { type: "image/png" }));

    renderChat("![Fresh](/tmp/qa/fresh.png)");

    expect(await screen.findByAltText("Fresh", {}, { timeout: 2000 })).toHaveAttribute(
      "src",
      "blob:agent-image",
    );
    expect(mocks.customInstance).toHaveBeenCalledTimes(2);
  });

  it("leaves web images and non-image files to a plain element, without a request", () => {
    renderChat("![Remote](https://example.com/a.png)\n\n![Notes](notes.txt)");

    expect(screen.getByAltText("Remote")).toHaveAttribute("src", "https://example.com/a.png");
    expect(screen.getByAltText("Notes")).toHaveAttribute("src", "notes.txt");
    expect(screen.queryByRole("button", { name: /Full screen/ })).toBeNull();
    expect(mocks.customInstance).not.toHaveBeenCalled();
  });

  it("opens a loaded local agent image full screen in the lightbox and releases its blob on close", async () => {
    let urlSeq = 0;
    mocks.createObjectURL.mockImplementation(() => `blob:agent-image-${++urlSeq}`);
    const view = renderChat("![After the fix](/tmp/qa/my%20shot.png)");

    await screen.findByAltText("After the fix");
    fireEvent.click(screen.getByRole("button", { name: "Full screen: After the fix" }));

    const state = useImageLightboxStore.getState();
    expect(state.open).toBe(true);
    expect(state.images).toHaveLength(1);
    expect(state.images[0]).toMatchObject({
      alt: "After the fix",
      fileName: "my shot.png",
      mediaType: "image/png",
      src: "blob:agent-image-2",
    });
    expect(state.images[0]?.blob).toBeUndefined();

    // Unmounting the virtualized row revokes the inline URL, not the lightbox's own URL.
    view.unmount();
    expect(mocks.revokeObjectURL).toHaveBeenCalledWith("blob:agent-image-1");
    expect(mocks.revokeObjectURL).not.toHaveBeenCalledWith("blob:agent-image-2");

    useImageLightboxStore.getState().close();
    expect(mocks.revokeObjectURL).toHaveBeenCalledWith("blob:agent-image-2");
    expect(useImageLightboxStore.getState().images).toEqual([]);
  });

  it("opens an inline data URL image full screen with its MIME type", async () => {
    const dataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";
    renderChat(`![Inline chart](${dataUrl})`);

    // Decoded off screen first, so it enters the layout at its size.
    fireEvent.click(await screen.findByRole("button", { name: "Full screen: Inline chart" }));

    const state = useImageLightboxStore.getState();
    expect(state.open).toBe(true);
    expect(state.images[0]).toMatchObject({
      src: dataUrl,
      alt: "Inline chart",
      mediaType: "image/jpeg",
    });
  });

  it("gives an image on its own line its actions, and one in a sentence none", async () => {
    const view = renderChat("![Alone](/tmp/qa/alone.png)");
    await screen.findByAltText("Alone");
    const figure = view.container.querySelector("[data-image-figure=block]");
    expect(figure).toHaveClass("my-7");
    for (const name of ["Copy image", "Save image", "Full screen"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    view.unmount();

    const inline = renderChat("Click ![Icon](/tmp/qa/icon.png) to start");
    await screen.findByAltText("Icon");
    expect(inline.container.querySelector("[data-image-figure]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy image" })).toBeNull();
    expect(screen.getByRole("button", { name: "Full screen: Icon" })).toBeInTheDocument();
  });

  it("drops the fullscreen button if a local image fails to decode", async () => {
    renderChat("![Corrupt](/tmp/qa/corrupt.png)");

    const img = await screen.findByAltText("Corrupt");
    fireEvent.error(img);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTitle("Could not display this image.")).toBeInTheDocument();
  });

  it("holds a seen screenshot's box from the first layout when its row mounts again", async () => {
    const natural = stubNaturalSize(1280, 800);
    try {
      const first = renderChat("![Remount](/tmp/qa/remount.png)");
      const image = await screen.findByAltText("Remount");
      // The off-screen decode found its size before the image entered the layout.
      expect(image).toHaveAttribute("width", "1280");
      expect(image).toHaveAttribute("height", "800");
      first.unmount();

      // Scrolled back to: the bytes load again, the box is already there.
      let deliver: (blob: Blob) => void = () => {};
      mocks.customInstance.mockImplementation(
        () => new Promise<Blob>((resolve) => (deliver = resolve)),
      );
      renderChat("![Remount](/tmp/qa/remount.png)");
      // An <img> of its own, so it sizes as the image does, in a table cell too.
      const reserved = screen.getByAltText("Remount");
      expect(reserved).toHaveAttribute("aria-busy", "true");
      expect(reserved.getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);
      expect(reserved).toHaveAttribute("width", "1280");
      expect(reserved).toHaveAttribute("height", "800");

      deliver(new Blob(["png"], { type: "image/png" }));
      await waitFor(() => expect(screen.getByAltText("Remount")).not.toHaveAttribute("aria-busy"));
      const again = screen.getByAltText("Remount");
      expect(again.getAttribute("src")).toMatch(/^blob:/);
      expect(again).toHaveAttribute("width", "1280");
      expect(again).toHaveAttribute("height", "800");
    } finally {
      natural.restore();
    }
  });

  it("holds no box for a remembered screenshot once its file is gone", async () => {
    const natural = stubNaturalSize(1280, 800);
    try {
      const seen = renderChat("![Deleted](/tmp/qa/deleted.png)");
      await screen.findByAltText("Deleted");
      seen.unmount();

      mocks.customInstance.mockRejectedValue(
        serviceError(404, "NOT_FOUND", "Not found: /tmp/qa/deleted.png"),
      );
      const failed = renderChat("![Deleted](/tmp/qa/deleted.png)");
      await screen.findByTitle("Not found: /tmp/qa/deleted.png");
      failed.unmount();

      // Shown again: a loading chip, not a box the error would collapse.
      mocks.customInstance.mockImplementation(() => new Promise<Blob>(() => {}));
      renderChat("![Deleted](/tmp/qa/deleted.png)");
      expect(screen.queryByAltText("Deleted")).toBeNull();
      expect(screen.getByLabelText("Loading image")).toBeInTheDocument();
    } finally {
      natural.restore();
    }
  });

  it("fits the box to a width the markdown gives, before and after the bytes load", async () => {
    const natural = stubNaturalSize(1280, 800);
    try {
      const seen = renderChat('<img src="/tmp/qa/wide.png" alt="Wide" width="320">');
      await waitFor(() => expect(screen.getByAltText("Wide")).toHaveAttribute("height", "200"));
      expect(screen.getByAltText("Wide")).toHaveAttribute("width", "320");
      seen.unmount();

      mocks.customInstance.mockImplementation(() => new Promise<Blob>(() => {}));
      renderChat('<img src="/tmp/qa/wide.png" alt="Wide" width="320">');
      const reserved = screen.getByAltText("Wide");
      expect(reserved).toHaveAttribute("aria-busy", "true");
      expect(reserved).toHaveAttribute("width", "320");
      expect(reserved).toHaveAttribute("height", "200");
    } finally {
      natural.restore();
    }
  });

  it("shows an image the off-screen decode refused, and says so if it fails too", async () => {
    const decode = vi
      .spyOn(HTMLImageElement.prototype, "decode")
      .mockRejectedValue(new Error("EncodingError"));
    try {
      renderChat("![Refused](/tmp/qa/refused.svg)");
      const image = await screen.findByAltText("Refused");
      expect(image).not.toHaveAttribute("width");

      fireEvent.error(image);
      expect(screen.getByTitle("Could not display this image.")).toBeInTheDocument();
    } finally {
      decode.mockRestore();
    }
  });

  it("holds a box its markdown sizes on both sides until the image shows", async () => {
    let finishDecode: () => void = () => {};
    const decode = vi
      .spyOn(HTMLImageElement.prototype, "decode")
      .mockImplementation(() => new Promise<void>((resolve) => (finishDecode = resolve)));
    const natural = stubNaturalSize(1200, 400);
    let deliver: (blob: Blob) => void = () => {};
    mocks.customInstance.mockImplementation(
      () => new Promise<Blob>((resolve) => (deliver = resolve)),
    );
    try {
      renderChat('<img src="/tmp/qa/both.png" alt="Both" width="300" height="100">');
      expect(screen.getByAltText("Both")).toHaveAttribute("aria-busy", "true");
      expect(screen.getByAltText("Both")).toHaveAttribute("height", "100");

      // Bytes in, decoding off screen: still the box, never a loading chip.
      deliver(new Blob(["png"], { type: "image/png" }));
      await waitFor(() => expect(decode).toHaveBeenCalled());
      expect(screen.getByAltText("Both")).toHaveAttribute("aria-busy", "true");
      expect(screen.queryByLabelText("Loading image")).toBeNull();

      finishDecode();
      await waitFor(() => expect(screen.getByAltText("Both")).not.toHaveAttribute("aria-busy"));
      // Loaded, the width holds and the natural ratio sets the height.
      expect(screen.getByAltText("Both")).toHaveAttribute("width", "300");
      expect(screen.getByAltText("Both")).toHaveAttribute("height", "100");
    } finally {
      natural.restore();
      decode.mockRestore();
    }
  });

  it("holds no box for a remembered screenshot whose bytes stopped displaying", async () => {
    const natural = stubNaturalSize(1280, 800);
    try {
      const seen = renderChat("![Broken](/tmp/qa/broken.png)");
      fireEvent.error(await screen.findByAltText("Broken"));
      expect(screen.getByTitle("Could not display this image.")).toBeInTheDocument();
      seen.unmount();

      mocks.customInstance.mockImplementation(() => new Promise<Blob>(() => {}));
      renderChat("![Broken](/tmp/qa/broken.png)");
      expect(screen.queryByAltText("Broken")).toBeNull();
      expect(screen.getByLabelText("Loading image")).toBeInTheDocument();
    } finally {
      natural.restore();
    }
  });

  it("does not pin an SVG to the fallback size the browser reports for it", async () => {
    const natural = stubNaturalSize(240, 150);
    try {
      renderChat("![Diagram](/tmp/qa/diagram.svg)");
      const image = await screen.findByAltText("Diagram");
      fireEvent.load(image);

      expect(screen.getByAltText("Diagram")).not.toHaveAttribute("width");
      expect(screen.getByAltText("Diagram")).not.toHaveAttribute("height");
    } finally {
      natural.restore();
    }
  });

  it("relearns a remembered size when the file behind it changed", async () => {
    const natural = stubNaturalSize(800, 600);
    try {
      renderChat("![Replaced](/tmp/qa/replaced.png)");
      const image = await screen.findByAltText("Replaced");
      expect(image).toHaveAttribute("width", "800");

      // The agent overwrote the screenshot with a smaller one.
      Object.defineProperty(image, "naturalWidth", { value: 400, configurable: true });
      Object.defineProperty(image, "naturalHeight", { value: 300, configurable: true });
      fireEvent.load(image);

      expect(screen.getByAltText("Replaced")).toHaveAttribute("width", "400");
      expect(screen.getByAltText("Replaced")).toHaveAttribute("height", "300");
    } finally {
      natural.restore();
    }
  });

  it("does not wrap a linked image badge in a fullscreen button", async () => {
    renderChat("[![Build](/tmp/qa/badge.png)](https://ci.example.com)");

    await screen.findByAltText("Build");
    expect(screen.queryByRole("button", { name: /Full screen/ })).toBeNull();
    expect(screen.getByRole("link")).toHaveAttribute("href", "https://ci.example.com");
  });
});

describe("isLocalImageSource", () => {
  it.each(["/tmp/shot.png", "docs/qa/shot.PNG", "./diagram.svg", "file:///tmp/shot.png"])(
    "treats %s as an image on the host",
    (src) => {
      expect(isLocalImageSource(src)).toBe(true);
    },
  );

  it.each([
    "https://example.com/a.png",
    "//cdn.example.com/a.png",
    "data:image/png;base64,AAAA",
    "blob:abc",
    "/tmp/notes.txt",
  ])("leaves %s alone", (src) => {
    expect(isLocalImageSource(src)).toBe(false);
  });
});
