import { AxiosError, AxiosHeaders } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@/test-utils";
import { PreviewImageProvider, PreviewMarkdownImage } from "./PreviewMarkdownImage";

const readImageBlobMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/read-image-blob", () => ({
  readImageBlob: readImageBlobMock,
  readImageBlobQueryKey: (projectId: number, featureId: number, filePath: string) => [
    "read-image-blob",
    projectId,
    featureId,
    filePath,
  ],
}));

vi.mock("@/hooks/useObjectUrl", () => ({
  useObjectUrl: (blob: Blob | undefined) => (blob ? "blob:mock-image" : undefined),
}));

function notFoundError(): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError("Not Found", "ERR_BAD_REQUEST", undefined, undefined, {
    status: 404,
    statusText: "Not Found",
    headers,
    config: { headers },
    data: {},
  });
}

describe("PreviewMarkdownImage", () => {
  beforeEach(() => {
    readImageBlobMock.mockReset();
  });

  it("tries the file-relative image path first and falls back to repo-relative on 404", async () => {
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    readImageBlobMock.mockRejectedValueOnce(notFoundError()).mockResolvedValueOnce(png);

    render(
      <PreviewImageProvider value={{ projectId: 1, featureId: 2, baseDir: "docs/guides" }}>
        <PreviewMarkdownImage src="img/a.png" alt="diagram" />
      </PreviewImageProvider>,
    );

    await waitFor(() => {
      expect(screen.getByAltText("diagram")).toHaveAttribute("src", "blob:mock-image");
    });
    expect(readImageBlobMock).toHaveBeenNthCalledWith(
      1,
      1,
      2,
      "docs/guides/img/a.png",
      expect.any(AbortSignal),
    );
    expect(readImageBlobMock).toHaveBeenNthCalledWith(
      2,
      1,
      2,
      "img/a.png",
      expect.any(AbortSignal),
    );
  });

  it("stops at the file-relative image when it exists", async () => {
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    readImageBlobMock.mockResolvedValueOnce(png);

    render(
      <PreviewImageProvider value={{ projectId: 1, featureId: 2, baseDir: "docs/guides" }}>
        <PreviewMarkdownImage src="img/local.png" alt="local" />
      </PreviewImageProvider>,
    );

    await waitFor(() => {
      expect(screen.getByAltText("local")).toHaveAttribute("src", "blob:mock-image");
    });
    expect(readImageBlobMock).toHaveBeenCalledTimes(1);
    expect(readImageBlobMock).toHaveBeenCalledWith(
      1,
      2,
      "docs/guides/img/local.png",
      expect.any(AbortSignal),
    );
  });

  it("passes remote images straight through to a plain img element", () => {
    render(
      <PreviewImageProvider value={{ projectId: 1, featureId: 2, baseDir: "docs/guides" }}>
        <PreviewMarkdownImage src="https://example.com/hero.png" alt="remote" />
      </PreviewImageProvider>,
    );

    expect(screen.getByAltText("remote")).toHaveAttribute("src", "https://example.com/hero.png");
    expect(readImageBlobMock).not.toHaveBeenCalled();
  });
});
