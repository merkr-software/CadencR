// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useImageLightboxStore, type LightboxImage } from "./image-lightbox-store";

const state = () => useImageLightboxStore.getState();
const settled = () => new Promise((resolve) => setTimeout(resolve));

/** An image not held yet, whose load the test settles. */
function pending(id: string) {
  const settle: { resolve: (blob: Blob) => void; reject: (error: Error) => void }[] = [];
  const load = vi.fn(
    () => new Promise<Blob>((resolve, reject) => void settle.push({ resolve, reject })),
  );
  const image: LightboxImage = { id, src: null, alt: id, load };
  return {
    image,
    load,
    resolve: () => settle.at(-1)?.resolve(new Blob([id])),
    reject: (message: string) => settle.at(-1)?.reject(new Error(message)),
  };
}
const held = (id: string): LightboxImage => ({ id, src: `blob:${id}`, alt: id });
/** Far enough from the ends that no waiting image is a neighbour of the first. */
const spread = (images: LightboxImage[]) => [held("shown"), held("next"), ...images, held("last")];

beforeEach(() => {
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:new" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
});
afterEach(() => state().close());

describe("image loads of the viewer", () => {
  it("tries a failed image again when the reader comes back to it", async () => {
    const image = pending("a");
    state().openLightbox([image.image, held("b"), held("c"), held("d")]);
    image.reject("offline");
    await settled();
    expect(state().images[0]).toMatchObject({ loading: false, error: "offline" });

    state().setIndex(2);
    expect(image.load).toHaveBeenCalledOnce();
    state().setIndex(0);
    expect(state().images[0]).toMatchObject({ loading: true, error: undefined });
    image.resolve();
    await settled();
    expect(state().images[0]).toMatchObject({ src: "blob:new", loading: false });
  });

  it("loads a few thumbnails at a time, the image shown at once", async () => {
    const thumbs = ["1", "2", "3", "4", "5", "6", "7"].map(pending);
    state().openLightbox(spread(thumbs.map(({ image }) => image)));
    for (const { image } of thumbs) state().reveal(image.id);
    const started = () => thumbs.filter(({ load }) => load.mock.calls.length > 0).length;
    expect(started()).toBe(3);

    // Shown: it and its neighbours do not wait for their turn.
    state().setIndex(7);
    expect(thumbs[5].load).toHaveBeenCalledOnce();
    expect(started()).toBe(6);

    thumbs[0].resolve();
    await settled();
    expect(started()).toBe(7);
    expect(thumbs.every(({ load }) => load.mock.calls.length === 1)).toBe(true);
  });

  it("does not load a thumbnail that left before its turn, nor after closing", async () => {
    const thumbs = ["1", "2", "3", "4", "5"].map(pending);
    state().openLightbox(spread(thumbs.map(({ image }) => image)));
    const leave = thumbs.map(({ image }) => state().reveal(image.id));
    leave[3]();
    thumbs[0].resolve();
    await settled();
    expect(thumbs[3].load).not.toHaveBeenCalled();
    expect(thumbs[4].load).toHaveBeenCalledOnce();

    const late = pending("late");
    state().openLightbox(spread([late.image]));
    state().close();
    thumbs[1].resolve();
    await settled();
    expect(late.load).not.toHaveBeenCalled();
  });
});
