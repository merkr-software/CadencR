import { AxiosError, AxiosHeaders } from "axios";
import { describe, expect, it, vi } from "vitest";
import {
  parentDirectoryOf,
  pickFirstExistingPreviewPath,
  resolvePreviewLocalPathCandidates,
} from "./preview-path-resolution";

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

describe("parentDirectoryOf", () => {
  it("extracts workspace-relative, root, and external parent directories", () => {
    expect(parentDirectoryOf("README.md")).toBe("");
    expect(parentDirectoryOf("docs/guides/setup.md")).toBe("docs/guides");
    expect(parentDirectoryOf("/notes.md")).toBe("/");
    expect(parentDirectoryOf("/Users/alice/notes/sub/guide.md")).toBe("/Users/alice/notes/sub");
  });
});

describe("resolvePreviewLocalPathCandidates", () => {
  it("resolves bare relative links and images identically: file-relative first, then repo-relative", () => {
    // GitHub-style link in a package README (`packages/desktop/README.md`)
    expect(resolvePreviewLocalPathCandidates("packages/desktop", "src/App.tsx")).toEqual([
      "packages/desktop/src/App.tsx",
      "src/App.tsx",
    ]);
    // Identical resolution for Markdown links and images in nested docs
    expect(resolvePreviewLocalPathCandidates("docs/guides", "img/a.png")).toEqual([
      "docs/guides/img/a.png",
      "img/a.png",
    ]);
    expect(
      resolvePreviewLocalPathCandidates("docs/guides", "img/a.png?v=2#frag", {
        stripQueryHash: true,
      }),
    ).toEqual(["docs/guides/img/a.png", "img/a.png"]);
  });

  it("keeps explicit ./ and ../ targets anchored to the file directory without repo fallback", () => {
    expect(resolvePreviewLocalPathCandidates("docs/guides", "./setup.md")).toEqual([
      "docs/guides/setup.md",
    ]);
    expect(resolvePreviewLocalPathCandidates("docs/guides", "../README.md")).toEqual([
      "docs/README.md",
    ]);
    expect(resolvePreviewLocalPathCandidates("a/b/c", "../../x.png")).toEqual(["a/x.png"]);
  });

  it("treats root-level documents and leading-slash repo paths as single repo-relative targets", () => {
    expect(resolvePreviewLocalPathCandidates("", "packages/landing/hero.png")).toEqual([
      "packages/landing/hero.png",
    ]);
    expect(resolvePreviewLocalPathCandidates("docs/guides", "/assets/a.png")).toEqual([
      "assets/a.png",
    ]);
  });

  it("resolves external absolute base directories, file:// URIs, ~/ and OS absolute paths", () => {
    expect(resolvePreviewLocalPathCandidates("/Users/alice/notes/sub", "./sibling.md")).toEqual([
      "/Users/alice/notes/sub/sibling.md",
    ]);
    expect(resolvePreviewLocalPathCandidates("/Users/alice/notes/sub", "sibling.md")).toEqual([
      "/Users/alice/notes/sub/sibling.md",
    ]);
    expect(resolvePreviewLocalPathCandidates("/Users/alice/notes/sub", "../index.md")).toEqual([
      "/Users/alice/notes/index.md",
    ]);
    expect(resolvePreviewLocalPathCandidates("/", "./root-sibling.md")).toEqual([
      "/root-sibling.md",
    ]);
    expect(
      resolvePreviewLocalPathCandidates("docs", "file:///tmp/my%20shot.png", {
        stripQueryHash: true,
      }),
    ).toEqual(["/tmp/my shot.png"]);
    expect(resolvePreviewLocalPathCandidates("docs", "/tmp/shot.png")).toEqual(["/tmp/shot.png"]);
    expect(resolvePreviewLocalPathCandidates("docs", "~/Pictures/shot.png")).toEqual([
      "~/Pictures/shot.png",
    ]);
  });

  it("returns empty candidates for empty strings, foreign file:// hosts, and remote/inline URLs", () => {
    expect(resolvePreviewLocalPathCandidates("docs", "")).toEqual([]);
    expect(resolvePreviewLocalPathCandidates("docs", "https://example.com/a.png")).toEqual([]);
    expect(resolvePreviewLocalPathCandidates("docs", "http://example.com/a.png")).toEqual([]);
    expect(resolvePreviewLocalPathCandidates("docs", "data:image/png;base64,AAAA")).toEqual([]);
    expect(resolvePreviewLocalPathCandidates("docs", "//cdn.example.com/a.png")).toEqual([]);
    expect(resolvePreviewLocalPathCandidates("docs", "file://otherhost/share/a.png")).toEqual([]);
  });
});

describe("pickFirstExistingPreviewPath", () => {
  it("skips probing when there is only one candidate", async () => {
    const probe = vi.fn();
    await expect(pickFirstExistingPreviewPath(["docs/guides/setup.md"], probe)).resolves.toBe(
      "docs/guides/setup.md",
    );
    expect(probe).not.toHaveBeenCalled();
  });

  it("picks the file-relative path when it exists", async () => {
    const probe = vi
      .fn()
      .mockResolvedValue({ resolved_path: "/repo/packages/desktop/src/App.tsx" });
    await expect(
      pickFirstExistingPreviewPath(["packages/desktop/src/App.tsx", "src/App.tsx"], probe),
    ).resolves.toBe("packages/desktop/src/App.tsx");
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("packages/desktop/src/App.tsx");
  });

  it("falls back to repo-relative when the file-relative path returns 404", async () => {
    const probe = vi.fn().mockRejectedValueOnce(notFoundError());
    await expect(
      pickFirstExistingPreviewPath(["docs/guides/src/main.rs", "src/main.rs"], probe),
    ).resolves.toBe("src/main.rs");
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("docs/guides/src/main.rs");
  });

  it("keeps the file-relative candidate on non-404 errors (e.g. directory or broken symlink)", async () => {
    const probe = vi.fn().mockRejectedValueOnce(new Error("network failed"));
    await expect(
      pickFirstExistingPreviewPath(["docs/guides/img/a.png", "img/a.png"], probe),
    ).resolves.toBe("docs/guides/img/a.png");
  });
});
