import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationImage } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import { useImageLightboxStore } from "@/stores/image-lightbox-store";
import { openConversationImages } from "./conversation-gallery";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  blob: vi.fn(async (): Promise<Blob> => new Blob(["png"], { type: "image/png" })),
  toastError: vi.fn(),
}));
vi.mock("@/api/generated", () => ({ listConversationImages: mocks.list }));
vi.mock("@/lib/agent-image-blob", () => ({
  agentImageBlobQuery: (featureId: number, src: string) => ({
    queryKey: ["test-image", featureId, src],
    queryFn: mocks.blob,
  }),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

const posted = (message_id: number, src: string, alt = src): ConversationImage => ({
  kind: "posted",
  message_id,
  src,
  alt,
});
const attached = (message_id: number, data: string): ConversationImage => ({
  kind: "attached",
  message_id,
  media_type: "image/png",
  data,
});

const LIST = [
  posted(1, "/tmp/a.png"),
  attached(2, "AAAA"),
  attached(2, "BBBB"),
  posted(3, "/tmp/b.png"),
  posted(4, "/tmp/a.png"),
];

/** Lets every promise already resolved run its course. */
const settled = () => new Promise((resolve) => setTimeout(resolve));
const state = () => useImageLightboxStore.getState();
const shownImage = (id: string) => ({ id, src: `blob:${id}`, alt: id });

beforeEach(() => {
  mocks.list.mockReset().mockResolvedValue(LIST);
  queryClient.clear();
  mocks.blob.mockClear();
  mocks.toastError.mockClear();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:new" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
});
afterEach(() => state().close());

function open(messageId: number | null, src: string, alt = src): void {
  openConversationImages({
    featureId: 7,
    messageId,
    shown: { kind: "posted", src, alt },
    images: [shownImage("opened")],
  });
}

describe("openConversationImages", () => {
  it("places the opened image where its message shows it, not at another copy", async () => {
    open(1, "/tmp/a.png");
    expect(state()).toMatchObject({ open: true, index: 0, expanding: true });
    await vi.waitFor(() => expect(state().expanding).toBe(false));
    expect(state().images).toHaveLength(LIST.length);
    expect(state().index).toBe(0);
    expect(state().images[0].id).toBe("opened");
  });

  it("tells two copies in one message apart by their alt text", async () => {
    mocks.list.mockResolvedValue([
      posted(1, "/tmp/a.png", "Before"),
      posted(1, "/tmp/b.png"),
      posted(1, "/tmp/a.png", "After"),
    ]);
    open(1, "/tmp/a.png", "After");
    await vi.waitFor(() => expect(state().index).toBe(2));
  });

  it("starts a fetch again when the row that shared it unmounts", async () => {
    mocks.blob.mockImplementationOnce(() => new Promise(() => {}));
    open(1, "/tmp/a.png");
    // Its neighbours are the attachment, held, and the last copy of the file.
    await vi.waitFor(() => expect(mocks.blob).toHaveBeenCalledOnce());
    await queryClient.cancelQueries({ queryKey: ["test-image", 7, "/tmp/a.png"] });
    await vi.waitFor(() => expect(state().images[4]).toMatchObject({ src: "blob:new" }));
    expect(mocks.blob).toHaveBeenCalledTimes(2);
  });

  it("takes the latest copy when the message is not saved yet", async () => {
    open(null, "/tmp/a.png");
    await vi.waitFor(() => expect(state().index).toBe(4));
  });

  it("replaces all the images of a prompt, keeping the one clicked", async () => {
    openConversationImages({
      featureId: 7,
      messageId: 2,
      shown: { kind: "attached", count: 2 },
      images: [shownImage("first"), shownImage("second")],
      index: 1,
    });
    await vi.waitFor(() => expect(state().images).toHaveLength(LIST.length));
    expect(state().images[state().index].id).toBe("second");
  });

  it("loads only the images next to the one shown", async () => {
    open(3, "/tmp/b.png");
    await vi.waitFor(() => expect(state().index).toBe(3));
    await vi.waitFor(() => expect(mocks.blob).toHaveBeenCalledOnce());
    expect(state().images[0]).toMatchObject({ src: null, loading: true });
    state().step(-1);
    state().step(-1);
    await vi.waitFor(() => expect(state().images[0]).toMatchObject({ src: "blob:new" }));
  });

  it("stays on the opened image when it is not in the list", async () => {
    open(9, "/tmp/unknown.png");
    await vi.waitFor(() => expect(state().expanding).toBe(false));
    expect(state().images).toHaveLength(1);
  });

  it("says so when the other images cannot be listed, and keeps the opened one", async () => {
    mocks.list.mockRejectedValue(new Error("offline"));
    open(1, "/tmp/a.png");
    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
    expect(state()).toMatchObject({ open: true, expanding: false });
    expect(state().images).toHaveLength(1);
  });

  it("drops a list that lands after the viewer closed", async () => {
    let list: (images: ConversationImage[]) => void = () => {};
    mocks.list.mockReturnValue(new Promise((resolve) => (list = resolve)));
    open(1, "/tmp/a.png");
    state().close();
    list(LIST);
    await settled();
    expect(state()).toMatchObject({ open: false, images: [] });
  });

  it("drops a list that lands after another image was opened", async () => {
    let list: (images: ConversationImage[]) => void = () => {};
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (list = resolve)));
    open(1, "/tmp/a.png");
    state().close();
    mocks.list.mockReturnValueOnce(new Promise(() => {}));
    open(3, "/tmp/b.png");
    list(LIST);
    await settled();
    expect(state()).toMatchObject({ open: true, expanding: true, index: 0 });
    expect(state().images).toHaveLength(1);
  });
});
