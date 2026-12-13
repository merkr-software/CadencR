import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { createTestQueryClient, render } from "@/test-utils";
import type { MarketplaceListing } from "@/lib/marketplace-listings";
import type { ListingMedia } from "@/lib/marketplace-media";
import { useImageLightboxStore } from "@/stores/image-lightbox-store";
import { PluginGallery } from "./PluginGallery";
import { PluginMark } from "./PluginBits";

interface MediaRequest {
  url: string;
  params?: { sha256?: string };
}

const mocks = vi.hoisted(() => ({
  customInstance: vi.fn<(request: MediaRequest) => Promise<Blob>>(),
  createObjectURL: vi.fn((blob: Blob) => `blob:${blob.size}`),
  revokeObjectURL: vi.fn(),
}));

vi.mock("@/api/client", () => ({ customInstance: mocks.customInstance }));

const shot = (slot: string, sha: string, caption?: string) => ({
  slot,
  sha256: sha.repeat(64),
  mediaType: "image/webp" as const,
  width: 1600,
  height: 1000,
  ...(caption ? { caption } : {}),
});

const media: ListingMedia = {
  target: { kind: "theme", id: "ember", version: "0.1.0" },
  icon: { ...shot("icon", "c"), mediaType: "image/png", width: 512, height: 512 },
  gallery: [shot("gallery-1", "a", "Conversation view"), shot("gallery-3", "b")],
};

function listing(
  withMedia: ListingMedia | undefined,
  extra: Partial<MarketplaceListing> = {},
): MarketplaceListing {
  return {
    key: "theme:ember",
    kind: "theme",
    contributes: ["theme"],
    id: "ember",
    name: "Ember",
    description: "Warm charcoal",
    authors: [],
    versions: [{ version: "0.1.0", minApp: "0.15.0", platforms: [], media: withMedia }],
    recommended: "0.1.0",
    inCatalog: true,
    availableHere: true,
    ...extra,
  };
}

/** The service's error, as the API client hands it on (its Blob body already decoded). */
const serviceError = (status: number, code: string, error: string) => ({
  response: { status, data: { code, error } },
});

/** Fail the requests whose path ends with one of `slots`; load the others. */
function failing(slots: readonly string[], error: unknown) {
  mocks.customInstance.mockImplementation(({ url }: MediaRequest) =>
    slots.some((slot) => url.endsWith(`/${slot}`))
      ? Promise.reject(error)
      : Promise.resolve(new Blob([url], { type: "image/webp" })),
  );
}

function renderFailingGallery(images: ListingMedia = media) {
  const queryClient = createTestQueryClient();
  // Keep the hook's retry policy, without waiting for the default backoff.
  queryClient.setQueryDefaults(["/api/marketplace/media"], { retryDelay: 0 });
  render(<PluginGallery listing={listing(images)} version="0.1.0" />, { queryClient });
}

beforeEach(() => {
  mocks.customInstance.mockReset();
  mocks.customInstance.mockImplementation(({ url }: MediaRequest) =>
    Promise.resolve(new Blob([url], { type: "image/webp" })),
  );
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: mocks.createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: mocks.revokeObjectURL,
  });
  useImageLightboxStore.getState().close();
});

describe("PluginGallery", () => {
  it("shows nothing without a gallery", () => {
    const { container } = render(<PluginGallery listing={listing(undefined)} version="0.1.0" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("loads each image through the service by its signed slot and digest and opens the viewer there", async () => {
    render(<PluginGallery listing={listing(media)} version="0.1.0" />);
    expect(screen.getByText("Screenshots · 2")).toBeInTheDocument();
    expect(screen.getAllByRole("status", { name: "Loading image" }).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(mocks.customInstance).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "/api/marketplace/media/theme/ember/0.1.0/gallery-3",
          params: { sha256: "b".repeat(64) },
          responseType: "blob",
        }),
      ),
    );
    const second = screen.getByRole("button", { name: "Screenshot 2 of 2" });
    await waitFor(() => expect(second.querySelector("img")).not.toBeNull());
    expect(second).toHaveStyle({ aspectRatio: "1600 / 1000" });
    fireEvent.click(second);
    const state = useImageLightboxStore.getState();
    expect(state.open).toBe(true);
    expect(state.index).toBe(1);
    expect(state.images.map((image) => image.alt)).toEqual([
      "Conversation view",
      "Screenshot 2 of 2",
    ]);
    expect(state.images[1]?.fileName).toBe("ember-0.1.0-gallery-3.webp");
    expect(state.images.map((image) => image.title)).toEqual(["Conversation view", undefined]);
  });

  it("says when an image cannot be loaded and retries on request", async () => {
    failing(
      ["gallery-1", "gallery-3", "icon"],
      serviceError(502, "MARKETPLACE_MEDIA_UNAVAILABLE", "digest mismatch"),
    );
    renderFailingGallery();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("MARKETPLACE_MEDIA_UNAVAILABLE: digest mismatch");
    const attempts = () =>
      mocks.customInstance.mock.calls.filter(([request]) => request.url.endsWith("/gallery-1"));
    expect(attempts()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(attempts()).toHaveLength(4));
  });

  it("names a lost connection as such, not as an unknown operation outcome", async () => {
    failing(["gallery-1"], { code: "ERR_NETWORK", message: "Network Error" });
    renderFailingGallery();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The connection to Cadencr was lost or timed out.");
    expect(alert).not.toHaveTextContent(/outcome is unknown/);
  });

  it("drops an image the service does not sign, without an error or a retry", async () => {
    failing(
      ["gallery-1", "icon"],
      serviceError(404, "MARKETPLACE_MEDIA_NOT_FOUND", "no verified catalog signs this image"),
    );
    renderFailingGallery();
    await waitFor(() => expect(screen.getByText("Screenshots · 1")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Screenshot 1 of 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Conversation view" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    const requested = mocks.customInstance.mock.calls.filter(([request]) =>
      request.url.endsWith("/gallery-1"),
    );
    expect(requested).toHaveLength(1);
  });

  it("reports a failed icon on its own line when there is no gallery", async () => {
    failing(["icon"], serviceError(502, "MARKETPLACE_MEDIA_UNAVAILABLE", "download failed"));
    const iconOnly = { ...media, gallery: [] };
    renderFailingGallery(iconOnly);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("MARKETPLACE_MEDIA_UNAVAILABLE: download failed");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/Screenshots/)).toBeNull();
  });

  it("gives the viewer an image that was still loading once it arrives", async () => {
    let finish: (blob: Blob) => void = () => {};
    mocks.customInstance.mockImplementation(({ url }: MediaRequest) =>
      url.endsWith("/gallery-3")
        ? new Promise<Blob>((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(new Blob([url], { type: "image/webp" })),
    );
    render(<PluginGallery listing={listing(media)} version="0.1.0" />);
    const first = screen.getByRole("button", { name: "Conversation view" });
    await waitFor(() => expect(first.querySelector("img")).not.toBeNull());
    fireEvent.click(first);
    expect(useImageLightboxStore.getState().images[1]).toMatchObject({ src: null, loading: true });
    finish(new Blob(["late image"], { type: "image/webp" }));
    await waitFor(() =>
      expect(useImageLightboxStore.getState().images[1]).toMatchObject({
        src: "blob:10",
        loading: false,
      }),
    );
    expect(useImageLightboxStore.getState().images[0]?.src).toMatch(/^blob:/);
  });

  it("clamps an extreme aspect ratio so a thumbnail stays a sane size", () => {
    const extreme: ListingMedia = {
      ...media,
      gallery: [
        { ...shot("gallery-1", "a"), width: 8192, height: 1 },
        { ...shot("gallery-2", "b"), width: 1, height: 8192 },
      ],
    };
    render(<PluginGallery listing={listing(extreme)} version="0.1.0" />);
    expect(screen.getByRole("button", { name: "Screenshot 1 of 2" })).toHaveStyle({
      aspectRatio: "3 / 1",
    });
    expect(screen.getByRole("button", { name: "Screenshot 2 of 2" })).toHaveStyle({
      aspectRatio: "1 / 2",
    });
  });
});

describe("PluginMark", () => {
  it("lays the signed icon over the monogram once it loads", async () => {
    const { container } = render(<PluginMark listing={listing(media)} />);
    expect(container).toHaveTextContent("EM");
    await waitFor(() => expect(container.querySelector("img.mp-mark-icon")).not.toBeNull());
    expect(mocks.customInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/marketplace/media/theme/ember/0.1.0/icon",
        params: { sha256: "c".repeat(64) },
      }),
    );
  });

  it("keeps an installed provider's package icon underneath its signed icon", async () => {
    const provider = listing(
      { ...media, target: { kind: "provider", id: "claude_code", version: "0.1.0" } },
      {
        key: "provider:claude_code",
        kind: "provider",
        contributes: ["provider"],
        id: "claude_code",
        name: "Claude Code",
        installed: { version: "0.1.0", active: true, usable: true, restartRequired: false },
      },
    );
    const { container } = render(<PluginMark listing={provider} />);
    const fallback = container.querySelector(".mp-mark-fallback");
    expect(fallback?.querySelector("img")).not.toBeNull();
    expect(container).not.toHaveTextContent("CC");
    await waitFor(() => expect(container.querySelector("img.mp-mark-icon")).not.toBeNull());
    // Still there, hidden by `.mp-mark:has(> .mp-mark-icon)`: shown again if the icon goes.
    expect(container.querySelector(".mp-mark-fallback img")).not.toBeNull();
  });
});
