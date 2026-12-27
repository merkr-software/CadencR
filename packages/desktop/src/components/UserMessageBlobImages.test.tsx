import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOB_REF_SCHEME } from "@/lib/blob-ref";
import { queryClient } from "@/lib/queryClient";
import { useImageLightboxStore } from "@/stores/image-lightbox-store";
import { parseUserMessageContent } from "@/types/agent-types";
import { UserMessageImages } from "./UserMessageImages";

const HASH = "a".repeat(64);

const pngBlob = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  customInstance: mocks.request,
}));

function withQueryClient(
  ui: React.ReactElement,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

/** A message whose payloads the backend moved to the on-disk blob store. */
function blobBackedMessage(...hashes: string[]): string {
  return JSON.stringify([
    { type: "text", text: "look at this" },
    ...(hashes.length > 0 ? hashes : [HASH]).map((hash) => ({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: `${BLOB_REF_SCHEME}${hash}` },
    })),
  ]);
}

beforeEach(() => {
  mocks.request.mockImplementation(async () => pngBlob());
});

afterEach(() => {
  act(() => useImageLightboxStore.getState().close());
  queryClient.clear();
  vi.resetAllMocks();
});

describe("off-loaded user message images", () => {
  it("parses a blob reference as a hash rather than as base64 bytes", () => {
    const parsed = parseUserMessageContent(blobBackedMessage());

    expect(parsed.text).toBe("look at this");
    expect(parsed.images).toEqual([{ mediaType: "image/png", blobHash: HASH }]);
    // The reference must never be mistaken for a payload — that would render
    // "cadencr-blob://…" into an <img src> as a broken image.
    expect(parsed.images[0].base64).toBeUndefined();
  });

  it("fetches the payload and renders it as an object URL", async () => {
    const { images } = parseUserMessageContent(blobBackedMessage());

    render(withQueryClient(<UserMessageImages images={images} />));

    await waitFor(() =>
      expect(screen.getByRole("img")).toHaveAttribute("src", expect.stringMatching(/^blob:/)),
    );
  });

  it("says so when the blob can no longer be fetched", async () => {
    // A 404 means the bytes are gone — the blob dir was cleared, or the message
    // is being read on a machine that doesn't hold it. Rendering the same
    // placeholder as "still loading" leaves the user waiting on nothing.
    mocks.request.mockRejectedValueOnce(new Error("404"));
    const { images } = parseUserMessageContent(blobBackedMessage());

    render(withQueryClient(<UserMessageImages images={images} />));

    expect(await screen.findByText(/no longer available in local storage/i)).toBeInTheDocument();
  });

  it("keeps the viewer's images once their message scrolls away", async () => {
    const LATE = "b".repeat(64);
    const late: ((blob: Blob) => void)[] = [];
    mocks.request.mockImplementation(({ url }: { url: string }) =>
      url.endsWith(LATE)
        ? new Promise<Blob>((resolve) => void late.push(resolve))
        : Promise.resolve(pngBlob()),
    );
    const revoked = vi.spyOn(URL, "revokeObjectURL");
    const { images } = parseUserMessageContent(blobBackedMessage(HASH, LATE));
    const { unmount } = render(withQueryClient(<UserMessageImages images={images} />, queryClient));
    fireEvent.click(await screen.findByRole("button", { name: "Open attached image 1" }));
    unmount();

    const shown = () => useImageLightboxStore.getState().images;
    expect(revoked).toHaveBeenCalled();
    expect(revoked).not.toHaveBeenCalledWith(shown()[0].src);
    // The second was still downloading for the row, which gave up on it.
    await waitFor(() => expect(late.length).toBeGreaterThan(1));
    act(() => late.at(-1)?.(pngBlob()));
    await waitFor(() => expect(shown()[1].src).toMatch(/^blob:/));
  });

  it("renders without a QueryClient when nothing was off-loaded", () => {
    // The common case must not require react-query: a plain inline payload
    // renders in isolation, with no provider in the tree.
    const inline = JSON.stringify([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
    ]);
    const { images } = parseUserMessageContent(inline);

    expect(() => render(<UserMessageImages images={images} />)).not.toThrow();
  });
});
