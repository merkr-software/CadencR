import { describe, expect, it } from "vitest";
import {
  fileReferenceHref,
  parseAgentFileHref,
  parseFileReferenceHref,
  parseFileReferences,
} from "./file-reference";

describe("parseFileReferences", () => {
  it("finds a bare relative path with a recognized extension", () => {
    const matches = parseFileReferences("see src/main.rs for the entry point");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ path: "src/main.rs", line: undefined, col: undefined });
  });

  it("finds a path with a line number", () => {
    const matches = parseFileReferences("check src/main.rs:42");
    expect(matches[0]).toMatchObject({ path: "src/main.rs", line: 42, col: undefined });
  });

  it("finds a path with a line and column", () => {
    const matches = parseFileReferences("error at src/main.rs:42:7");
    expect(matches[0]).toMatchObject({ path: "src/main.rs", line: 42, col: 7 });
  });

  it("finds a single filename with no directory", () => {
    const matches = parseFileReferences("edit README.md next");
    expect(matches[0]).toMatchObject({ path: "README.md" });
  });

  it("finds multiple references in the same text", () => {
    const matches = parseFileReferences("compare src/a.ts:1 against src/b.ts:2");
    expect(matches.map((m) => m.path)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("does not match a version-like token", () => {
    expect(parseFileReferences("upgrade to v1.2.3")).toHaveLength(0);
  });

  it("does not match an aspect ratio or a URL with a port", () => {
    expect(parseFileReferences("a 16:9 image")).toHaveLength(0);
    expect(parseFileReferences("see http://example.com:8080/path")).toHaveLength(0);
  });

  it("does not match an unrecognized extension", () => {
    expect(parseFileReferences("open notes.xyz123")).toHaveLength(0);
  });

  it("does not match past a trailing identifier character", () => {
    // "foo.tsx2" is not a reference to "foo.tsx" — the match must not stop
    // short of a token boundary.
    expect(parseFileReferences("import foo.tsx2 from somewhere")).toHaveLength(0);
  });

  it("reports character offsets so a caller can splice the match out", () => {
    const text = "see src/main.rs:42 now";
    const matches = parseFileReferences(text);
    expect(text.slice(matches[0].start, matches[0].end)).toBe("src/main.rs:42");
  });

  it("matches multi-dot filenames, hidden dirs, relative prefixes, ranges, and trailing punctuation", () => {
    expect(parseFileReferences("Updated VirtualSkillWizard.test.ts:12-24.")).toMatchObject([
      { path: "VirtualSkillWizard.test.ts", line: 12, col: undefined },
    ]);
    expect(parseFileReferences("Read .claude/rules/error-handling.md now")).toMatchObject([
      { path: ".claude/rules/error-handling.md" },
    ]);
    expect(parseFileReferences("See ./scripts/dev.mjs#L10-L20")).toMatchObject([
      { path: "./scripts/dev.mjs", line: 10 },
    ]);
    expect(
      parseFileReferences("Patch patches/react-virtuoso@4.18.24.patch:52:3-60:1"),
    ).toMatchObject([{ path: "patches/react-virtuoso@4.18.24.patch", line: 52, col: 3 }]);
    expect(parseFileReferences("Open /Users/rle/Projects/cadencr/README.md.")).toMatchObject([
      { path: "/Users/rle/Projects/cadencr/README.md" },
    ]);
  });

  it("does not match email addresses or web URLs with file-like tails", () => {
    expect(parseFileReferences("contact dev@team.rs for help")).toHaveLength(0);
    expect(parseFileReferences("see https://example.com/docs/guide.md")).toHaveLength(0);
  });
});

describe("fileReferenceHref / parseFileReferenceHref", () => {
  it("round-trips a path with a line and column", () => {
    const href = fileReferenceHref("src/main.rs", 42, 7);
    const parsed = parseFileReferenceHref(href);
    expect(parsed).toEqual({ path: "src/main.rs", line: 42, col: 7 });
  });

  it("round-trips a path with no line or column", () => {
    const href = fileReferenceHref("README.md");
    const parsed = parseFileReferenceHref(href);
    expect(parsed).toEqual({ path: "README.md", line: undefined, col: undefined });
  });

  it("round-trips a path with special characters", () => {
    const href = fileReferenceHref("src/a file (copy).ts", 3);
    const parsed = parseFileReferenceHref(href);
    expect(parsed?.path).toBe("src/a file (copy).ts");
    expect(parsed?.line).toBe(3);
  });

  it.each(["?line=", "?line=abc", "?line=0", "?line=-3", "?line=1.5"])(
    "drops a line that names no position (%s)",
    (query) => {
      expect(parseFileReferenceHref(`cadencr-file:src%2Fa.ts${query}&col=4`)).toEqual({
        path: "src/a.ts",
      });
    },
  );

  it("drops a column that names no position, keeping the line", () => {
    expect(parseFileReferenceHref("cadencr-file:src%2Fa.ts?line=7&col=x")).toEqual({
      path: "src/a.ts",
      line: 7,
    });
  });

  it("returns null for an href using a different scheme", () => {
    expect(parseFileReferenceHref("cadencr-conversation:feature/1")).toBeNull();
    expect(parseFileReferenceHref("https://example.com")).toBeNull();
  });
});

describe("parseAgentFileHref", () => {
  it("drops a zero line, which names no position", () => {
    expect(parseAgentFileHref("src/a.ts:0")).toEqual({ path: "src/a.ts" });
    expect(parseAgentFileHref("src/a.ts:3:0")).toEqual({ path: "src/a.ts", line: 3 });
  });

  it("reads repo-relative paths with optional line and column", () => {
    expect(parseAgentFileHref("package.json")).toEqual({ path: "package.json" });
    expect(parseAgentFileHref("src/lib/foo.ts:42")).toEqual({ path: "src/lib/foo.ts", line: 42 });
    expect(parseAgentFileHref("foo.ts:42:7")).toEqual({ path: "foo.ts", line: 42, col: 7 });
  });

  it("reads GitHub-style line anchors", () => {
    expect(parseAgentFileHref("src/foo.ts#L12")).toEqual({ path: "src/foo.ts", line: 12 });
    expect(parseAgentFileHref("src/foo.ts#L12-L30")).toEqual({ path: "src/foo.ts", line: 12 });
    expect(parseAgentFileHref("src/foo.ts#L12C4")).toEqual({
      path: "src/foo.ts",
      line: 12,
      col: 4,
    });
  });

  it("reads absolute and file:// paths, decoding escapes", () => {
    expect(parseAgentFileHref("/Users/me/repo/a%20b.rs:3")).toEqual({
      path: "/Users/me/repo/a b.rs",
      line: 3,
    });
    expect(parseAgentFileHref("file:///Users/me/repo/Makefile")).toEqual({
      path: "/Users/me/repo/Makefile",
    });
    expect(parseAgentFileHref("./scripts/dev.mjs")).toEqual({ path: "./scripts/dev.mjs" });
  });

  it("reads extensionless well-known names, Windows paths and line ranges", () => {
    expect(parseAgentFileHref("docker/Dockerfile")).toEqual({ path: "docker/Dockerfile" });
    expect(parseAgentFileHref("C:\\repo\\main.rs:7")).toEqual({
      path: "C:\\repo\\main.rs",
      line: 7,
    });
    expect(parseAgentFileHref("src/a.ts:42-50")).toEqual({ path: "src/a.ts", line: 42 });
    expect(parseAgentFileHref("src/a.ts:42:5-50:12")).toEqual({
      path: "src/a.ts",
      line: 42,
      col: 5,
    });
    expect(parseAgentFileHref("src/a.ts#l14-l22")).toEqual({ path: "src/a.ts", line: 14 });
  });

  it("reads documents, images, logs, patches, dotfiles, section anchors, and local fs paths", () => {
    expect(parseAgentFileHref("/private/tmp/shot.png")).toEqual({ path: "/private/tmp/shot.png" });
    expect(parseAgentFileHref("/tmp/payslip.pdf")).toEqual({ path: "/tmp/payslip.pdf" });
    expect(parseAgentFileHref(".turbo/runs.csv")).toEqual({ path: ".turbo/runs.csv" });
    expect(parseAgentFileHref("patches/pkg@1.2.patch:52")).toEqual({
      path: "patches/pkg@1.2.patch",
      line: 52,
    });
    expect(parseAgentFileHref("packages/infra/main.tf:995")).toEqual({
      path: "packages/infra/main.tf",
      line: 995,
    });
    expect(parseAgentFileHref("packages/site/src/pages/index.astro:119")).toEqual({
      path: "packages/site/src/pages/index.astro",
      line: 119,
    });
    expect(parseAgentFileHref("packages/desktop/.gitignore:4")).toEqual({
      path: "packages/desktop/.gitignore",
      line: 4,
    });
    expect(parseAgentFileHref(".env.local")).toEqual({ path: ".env.local" });
    expect(parseAgentFileHref("docs/ARCHITECTURE.md#authentication")).toEqual({
      path: "docs/ARCHITECTURE.md",
    });
    expect(parseAgentFileHref("~/.agents/skills/finish-job/SKILL.md")).toEqual({
      path: "~/.agents/skills/finish-job/SKILL.md",
    });
    expect(parseAgentFileHref("/private/tmp/cadencr-rust.SB3Ifh")).toEqual({
      path: "/private/tmp/cadencr-rust.SB3Ifh",
    });
    expect(parseAgentFileHref("/private/tmp/SHA256SUMS")).toEqual({
      path: "/private/tmp/SHA256SUMS",
    });
    expect(parseAgentFileHref("file://localhost/Users/me/repo/a%23b.rs#L5")).toEqual({
      path: "/Users/me/repo/a#b.rs",
      line: 5,
    });
    expect(parseAgentFileHref("/usr/local/share/doc/README")).toEqual({
      path: "/usr/local/share/doc/README",
    });
    expect(parseAgentFileHref("/nix/store/abc-pkg/LICENSE")).toEqual({
      path: "/nix/store/abc-pkg/LICENSE",
    });
    expect(parseAgentFileHref("file://otherhost/share/a.rs")).toBeNull();
  });

  it("avoids false positives on URLs with ports/queries, bare domains, code expressions, and runs in linear time on + blobs", () => {
    expect(
      parseFileReferences(
        "see https://example.com:8080/docs/guide.md and https://example.com/view?file=src/app.ts and https://example.com/a%20b/guide.md and localhost:5173/index.html",
      ),
    ).toEqual([]);
    expect(
      parseFileReferences(
        "visit example.org, call console.log or items.map, read process.env, user.profile, auth.service, std.out",
      ),
    ).toEqual([]);
    expect(
      parseFileReferences("inspect logs/build.log and /tmp/app.log:5 and src/main.c").map(
        (m) => m.path,
      ),
    ).toEqual(["logs/build.log", "/tmp/app.log", "src/main.c"]);

    // Regression guard against O(N²) backtracking on long base64 / `+`-heavy text.
    const start = performance.now();
    expect(parseFileReferences("A+".repeat(15_000) + ".unknown")).toEqual([]);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("leaves routes and folders that merely contain a slash to the link router", () => {
    for (const href of ["/api/agents/x", "docs/", "src/components", "src/README", "a/b:12"]) {
      expect(parseAgentFileHref(href)).toBeNull();
    }
  });

  it("leaves web, app and in-page links to the link router", () => {
    for (const href of [
      "https://example.com/a.ts",
      "http://127.0.0.1:5100/api/health",
      "localhost:5173/settings",
      "example.com",
      "v1.2",
      "mailto:a@b.co",
      "cadencr-file:src%2Ffoo.ts",
      "#section",
      "www.example.com/docs",
      "README",
      "",
    ]) {
      expect(parseAgentFileHref(href)).toBeNull();
    }
  });
});
