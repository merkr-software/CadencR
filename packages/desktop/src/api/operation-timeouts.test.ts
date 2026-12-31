import { describe, expect, it } from "vitest";
import { customInstance } from "./client";
import {
  agentExtensionOperationTimeout,
  archiveOperationTimeout,
  autoNameOperationTimeout,
  pullRequestOperationTimeout,
  draftAttachmentOperationTimeout,
  isNoTimeoutPath,
  meshOperationTimeout,
  neovimOperationTimeout,
  projectUpdateOperationTimeout,
  worktreeRemovalOperationTimeout,
} from "./operation-timeouts";

describe("auto-rename request timeout", () => {
  it.each(["/api/features/42/auto-name", "/api/features/42/auto-name?source=title"])(
    "waits for the service deadlines for %s",
    async (url) => {
      const timeout = await customInstance<number>({
        method: "POST",
        url,
        adapter: async (config) => ({
          data: config.timeout,
          status: 200,
          statusText: "OK",
          headers: {},
          config,
        }),
      });
      expect(timeout).toBe(180000);
    },
  );

  it.each([
    { method: "GET", url: "/api/features/42/auto-name" },
    { method: "POST", url: "/api/features/42/auto-name-history" },
  ])("keeps $method $url on its normal timeout", (config) => {
    expect(autoNameOperationTimeout(config)).toBeUndefined();
  });
});

describe("pull request timeouts", () => {
  it.each([
    ["/api/features/42/pull-request-text", 210000],
    ["/api/git/pr/create", 120000],
  ])("keeps %s alive for the backend's own budget", async (url, expected) => {
    const timeout = await customInstance<number>({
      method: "POST",
      url,
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(expected);
  });

  it.each([
    { method: "GET", url: "/api/git/pr/creation" },
    { method: "POST", url: "/api/git/pr/creations" },
  ])("keeps $method $url on its normal timeout", (config) => {
    expect(pullRequestOperationTimeout(config)).toBeUndefined();
  });
});

describe("Neovim initialization request timeout", () => {
  it.each(["/api/neovim/start", "/api/features/7/neovim/open"])(
    "keeps %s alive for the backend initialization budget",
    async (url) => {
      const timeout = await customInstance<number>({
        method: "POST",
        url,
        adapter: async (config) => ({
          data: config.timeout,
          status: 200,
          statusText: "OK",
          headers: {},
          config,
        }),
      });
      expect(timeout).toBe(120000);
    },
  );

  it.each([
    { method: "GET", url: "/api/neovim/start" },
    { method: "POST", url: "/api/neovim/migration" },
    { method: "POST", url: "/api/features/7/neovim/open/extra" },
    { method: "POST", url: "/api/features/not-a-number/neovim/open" },
  ])("keeps unrelated requests on their normal timeout", (config) => {
    expect(neovimOperationTimeout(config)).toBeUndefined();
  });

  it("preserves an explicit timeout", () => {
    expect(
      neovimOperationTimeout({ method: "POST", url: "/api/neovim/start", timeout: 5000 }),
    ).toBe(5000);
  });
});

describe("agent extension request timeout", () => {
  it("keeps CLI-driven installs alive past the default budget", () => {
    expect(
      agentExtensionOperationTimeout({ method: "POST", url: "/api/agent-extensions/mcp/install" }),
    ).toBe(900000);
    expect(
      agentExtensionOperationTimeout({ method: "GET", url: "/api/agent-extensions/skills" }),
    ).toBe(600000);
    expect(
      agentExtensionOperationTimeout({ method: "POST", url: "/api/git/status" }),
    ).toBeUndefined();
  });
});

describe("archive request timeout", () => {
  it.each(["/api/features/7/archive", "/api/features/7/archive-cleanup/retry"])(
    "waits for the whole cleanup the service runs before answering %s",
    async (url) => {
      const timeout = await customInstance<number>({
        method: "POST",
        url,
        adapter: async (config) => ({
          data: config.timeout,
          status: 200,
          statusText: "OK",
          headers: {},
          config,
        }),
      });
      expect(timeout).toBe(720000);
    },
  );

  it.each([
    { method: "GET", url: "/api/features/7/archive" },
    { method: "POST", url: "/api/features/7/archive-preview" },
  ])("keeps $method $url on its normal timeout", (config) => {
    expect(archiveOperationTimeout(config)).toBeUndefined();
  });
});

describe("draft attachment request timeout", () => {
  it.each(["GET", "PUT"])("leaves a slow link the time to %s a large file", async (method) => {
    const timeout = await customInstance<number>({
      method,
      url: "/api/features/42/draft-attachments/7d1f",
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(300000);
  });

  it("keeps their list, which carries no content, on its normal timeout", () => {
    const list = { method: "GET", url: "/api/features/42/draft-attachments" };
    expect(draftAttachmentOperationTimeout(list)).toBeUndefined();
  });
});

describe("project update request timeout", () => {
  it("waits for a folder move, which may copy the folder to another volume", async () => {
    const timeout = await customInstance<number>({
      method: "PATCH",
      url: "/api/projects/7",
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(600000);
  });

  it.each([
    { method: "DELETE", url: "/api/projects/7" },
    { method: "PATCH", url: "/api/projects/7/settings" },
  ])("keeps $method $url on its normal timeout", (config) => {
    expect(projectUpdateOperationTimeout(config)).toBeUndefined();
  });
});

describe("worktree removal request timeout", () => {
  it.each([
    "/api/git/worktree/safe?project_id=1&feature_id=2&force=false",
    "/api/git/worktree/orphan",
  ])("waits for the project's destroy commands before %s", async (url) => {
    const timeout = await customInstance<number>({
      method: "DELETE",
      url,
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(660000);
  });

  it.each([
    { method: "GET", url: "/api/git/worktree/safe?project_id=1&feature_id=2" },
    { method: "DELETE", url: "/api/git/worktrees" },
  ])("keeps $method $url on its normal timeout", (config) => {
    expect(worktreeRemovalOperationTimeout(config)).toBeUndefined();
  });
});

describe("long-running git and LSP no-timeout paths", () => {
  it.each([
    "/api/git/commit",
    "/api/git/push",
    "/api/git/update-branch",
    "/api/git/update-branch/continue",
    "/api/git/update-branch/abort",
    "/api/git/merge",
    "/api/git/merge?feature_id=1",
    "/api/lsp/sessions",
  ])("disables the 30s Axios timeout for %s", async (url) => {
    expect(isNoTimeoutPath(url)).toBe(true);
    const timeout = await customInstance<number>({
      method: "POST",
      url,
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(0);
  });

  it.each([
    "/api/git/commit-log",
    "/api/git/commit-graph",
    "/api/git/push-input",
    "/api/git/status",
  ])("does not match sibling prefix path %s", async (url) => {
    expect(isNoTimeoutPath(url)).toBe(false);
    const timeout = await customInstance<number>({
      method: "GET",
      url,
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(30000);
  });
});

describe("mesh pairing request timeout", () => {
  // The service's pairing deadline is 45 s and unpairing waits up to 30 s on
  // the machine first: the default 30 s cut lost their answer (and its code).
  it.each([
    { method: "POST", url: "/api/mesh/pair" },
    { method: "DELETE", url: "/api/mesh/nodes/22222222-2222-4222-8222-222222222222" },
  ])("waits a minute for $method $url", async ({ method, url }) => {
    const timeout = await customInstance<number>({
      method,
      url,
      params: { force: true },
      adapter: async (config) => ({
        data: config.timeout,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      }),
    });
    expect(timeout).toBe(60000);
  });

  it.each([
    { method: "POST", url: "/api/mesh/pairing-code" },
    { method: "GET", url: "/api/mesh/nodes" },
    { method: "POST", url: "/api/mesh/sync-now" },
  ])("keeps $method $url on its normal timeout", (config) => {
    expect(meshOperationTimeout(config)).toBeUndefined();
  });
});
