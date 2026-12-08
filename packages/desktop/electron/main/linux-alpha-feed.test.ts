import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import type { UpdateInfo } from "electron-updater";

const require = createRequire(import.meta.url);

interface FakeExecutor {
  request(options: { path: string }): Promise<string>;
}

interface ProviderResolvedFile {
  url: URL;
}

interface GitHubProviderLike {
  getLatestVersion(): Promise<UpdateInfo & { tag: string }>;
  resolveFiles(info: UpdateInfo & { tag: string }): ProviderResolvedFile[];
}

interface GitHubProviderCtor {
  new (
    options: { provider: "github"; owner: string; repo: string },
    updater: {
      allowPrerelease: boolean;
      channel: string;
      currentVersion: string;
      fullChangelog: boolean;
    },
    runtimeOptions: {
      platform: NodeJS.Platform;
      executor: FakeExecutor;
      isUseMultipleRangeRequest: boolean;
    },
  ): GitHubProviderLike;
}

const { GitHubProvider } = require("electron-updater/out/providers/GitHubProvider") as {
  GitHubProvider: GitHubProviderCtor;
};

const ATOM_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Cadencr CLI 0.2.0</title>
    <link rel="alternate" type="text/html" href="https://github.com/merkr-software/cadencr/releases/tag/cli%2Fv0.2.0"/>
    <content type="html">CLI release</content>
  </entry>
  <entry>
    <title>0.18.0</title>
    <link rel="alternate" type="text/html" href="https://github.com/merkr-software/cadencr/releases/tag/v0.18.0"/>
    <content type="html">macOS release without Linux yet</content>
  </entry>
  <entry>
    <title>0.17.0 (Linux alpha)</title>
    <link rel="alternate" type="text/html" href="https://github.com/merkr-software/cadencr/releases/tag/v0.17.0-linux-alpha"/>
    <content type="html">Linux alpha</content>
  </entry>
</feed>`;

const LINUX_FEED_YML = [
  "version: 0.17.0",
  "files:",
  "  - url: Cadencr-0.17.0-x86_64.AppImage",
  "    sha512: AAAA",
  "    size: 100",
  "  - url: Cadencr-0.17.0-amd64.deb",
  "    sha512: BBBB",
  "    size: 200",
  "path: Cadencr-0.17.0-x86_64.AppImage",
  "sha512: AAAA",
  "releaseDate: '2026-12-08T00:00:00.000Z'",
].join("\n");

describe("electron-updater GitHubProvider with vX.Y.Z-linux-alpha", () => {
  const previousArch = process.env.TEST_UPDATER_ARCH;

  afterEach(() => {
    if (previousArch === undefined) delete process.env.TEST_UPDATER_ARCH;
    else process.env.TEST_UPDATER_ARCH = previousArch;
  });

  it("fetches linux-alpha-linux.yml on the first try without a 404 when present", async () => {
    process.env.TEST_UPDATER_ARCH = "x64";
    const requestedPaths: string[] = [];
    const provider = new GitHubProvider(
      { provider: "github", owner: "merkr-software", repo: "cadencr" },
      {
        allowPrerelease: true,
        channel: "linux-alpha",
        currentVersion: "0.16.0",
        fullChangelog: false,
      },
      {
        platform: "linux",
        isUseMultipleRangeRequest: false,
        executor: {
          async request(options) {
            requestedPaths.push(options.path);
            if (options.path.endsWith("/releases.atom")) return ATOM_FEED;
            if (options.path.endsWith("/v0.17.0-linux-alpha/linux-alpha-linux.yml")) {
              return LINUX_FEED_YML;
            }
            throw new Error(`Not found: ${options.path}`);
          },
        },
      },
    );

    const info = await provider.getLatestVersion();
    expect(info.tag).toBe("v0.17.0-linux-alpha");
    expect(info.version).toBe("0.17.0");
    expect(requestedPaths).toEqual([
      "/merkr-software/cadencr/releases.atom",
      "/merkr-software/cadencr/releases/download/v0.17.0-linux-alpha/linux-alpha-linux.yml",
    ]);
    expect(provider.resolveFiles(info).map((file) => file.url.href)).toEqual([
      "https://github.com/merkr-software/cadencr/releases/download/v0.17.0-linux-alpha/Cadencr-0.17.0-x86_64.AppImage",
      "https://github.com/merkr-software/cadencr/releases/download/v0.17.0-linux-alpha/Cadencr-0.17.0-amd64.deb",
    ]);
  });

  it("falls back to latest-linux.yml if linux-alpha-linux.yml is absent", async () => {
    process.env.TEST_UPDATER_ARCH = "x64";
    const requestedPaths: string[] = [];
    const provider = new GitHubProvider(
      { provider: "github", owner: "merkr-software", repo: "cadencr" },
      {
        allowPrerelease: true,
        channel: "linux-alpha",
        currentVersion: "0.16.0",
        fullChangelog: false,
      },
      {
        platform: "linux",
        isUseMultipleRangeRequest: false,
        executor: {
          async request(options) {
            requestedPaths.push(options.path);
            if (options.path.endsWith("/releases.atom")) return ATOM_FEED;
            if (options.path.endsWith("/v0.17.0-linux-alpha/latest-linux.yml")) {
              return LINUX_FEED_YML;
            }
            throw new Error(`Not found: ${options.path}`);
          },
        },
      },
    );

    const info = await provider.getLatestVersion();
    expect(info.tag).toBe("v0.17.0-linux-alpha");
    expect(info.version).toBe("0.17.0");
    expect(requestedPaths).toEqual([
      "/merkr-software/cadencr/releases.atom",
      "/merkr-software/cadencr/releases/download/v0.17.0-linux-alpha/linux-alpha-linux.yml",
      "/merkr-software/cadencr/releases/download/v0.17.0-linux-alpha/latest-linux.yml",
    ]);
  });
});
