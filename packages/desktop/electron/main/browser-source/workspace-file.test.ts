import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { conversationFolder, isLibraryPath, openWorkspaceFile } from "./workspace-file";
import type { ConversationFolder } from "./workspace-file";

let root: string;
let folder: ConversationFolder;

async function put(file: string, content = "content"): Promise<string> {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "cadencr-source-")));
  await put("repo/.git/config");
  await put("repo/apps/web/src/App.tsx", "app");
  const found = await conversationFolder(path.join(root, "repo/apps/web"));
  if (!found) throw new Error("no folder");
  folder = found;
});
afterEach(() => rm(root, { recursive: true, force: true }));

const open = (file: string) => openWorkspaceFile(folder, file);

describe("conversationFolder", () => {
  it("finds the checkout around a conversation in a sub-folder", () => {
    expect(folder).toEqual({ cwd: `${root}/repo/apps/web`, checkout: `${root}/repo` });
  });

  it("is the folder itself outside Git, and nothing when it is gone", async () => {
    await put("plain/a.ts");
    const plain = path.join(root, "plain");
    // The temporary folder has no repository above it.
    expect(await conversationFolder(plain)).toEqual({ cwd: plain, checkout: plain });
    expect(await conversationFolder(path.join(root, "gone"))).toBeNull();
  });
});

describe("openWorkspaceFile", () => {
  it("gives a path relative to the conversation, absolute for a sibling package", async () => {
    const shared = await put("repo/packages/ui/Button.tsx", "button");
    expect(await open(`${folder.cwd}/src/App.tsx`)).toMatchObject({
      path: "src/App.tsx",
      content: "app",
    });
    expect(await open(shared)).toMatchObject({ path: shared, content: "button" });
  });

  it("refuses what is outside the checkout, however it is written", async () => {
    const outside = await put("other/App.tsx");
    await symlink(outside, `${folder.cwd}/src/link.tsx`);
    await symlink(path.join(root, "other"), `${folder.cwd}/linked`);
    expect(await open(outside)).toBeNull();
    expect(await open(`${folder.cwd}/../../../other/App.tsx`)).toBeNull();
    expect(await open(`${folder.cwd}/src/link.tsx`)).toBeNull();
    expect(await open(`${folder.cwd}/linked/App.tsx`)).toBeNull();
    expect(await open("/etc/hosts")).toBeNull();
    // A sibling whose name starts like the checkout's.
    expect(await open(await put("repo-copy/App.tsx"))).toBeNull();
  });

  it("refuses what is not a source file of the project", async () => {
    expect(await open("src/App.tsx")).toBeNull();
    expect(await open(`${folder.cwd}/src/App.tsx\0.png`)).toBeNull();
    expect(await open(`${folder.cwd}/src`)).toBeNull();
    expect(await open(`${folder.cwd}/src/Gone.tsx`)).toBeNull();
    expect(await open(`${root}/repo/.git/config`)).toBeNull();
    expect(await open(await put("repo/node_modules/lib/index.js"))).toBeNull();
    expect(await open(await put("repo/big.ts", "x".repeat(2 * 1024 * 1024 + 1)))).toBeNull();
  });

  it("refuses another worktree kept inside the checkout, not a submodule", async () => {
    await put("repo/.worktrees/other/.git", `gitdir: ${root}/repo/.git/worktrees/other\n`);
    await put("repo/vendor/.git", "gitdir: ../.git/modules/vendor\n");
    expect(await open(await put("repo/.worktrees/other/src/App.tsx"))).toBeNull();
    // The same submodule, when the checkout is itself a linked worktree.
    await put("repo/vendor2/.git", "gitdir: /main/.git/worktrees/repo/modules/vendor2\n");
    expect(await open(await put("repo/vendor/lib.ts"))).toMatchObject({ content: "content" });
    expect(await open(await put("repo/vendor2/lib.ts"))).toMatchObject({ content: "content" });
  });
});

it("recognizes a dependency by a whole folder name", () => {
  expect(isLibraryPath("/a/node_modules/x/i.js")).toBe(true);
  expect(isLibraryPath("/a/my_node_modules/x.js")).toBe(false);
});
