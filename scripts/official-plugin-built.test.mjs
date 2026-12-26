import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const workflow = (name) => parse(readFileSync(`.github/workflows/${name}`, "utf8"));
const policy = json("plugins/release-policy.json");

/** Every payload file of the reviewed policy, with the source path Git would hold. */
const payloadFiles = Object.entries(policy.plugins).flatMap(([plugin, entry]) =>
  Object.entries(entry.payloads).flatMap(([target, { directory, files }]) =>
    Object.entries(files).map(([name, file]) => ({
      plugin,
      entry,
      target,
      name,
      path: join(directory, file.source ?? name),
      ...file,
    })),
  ),
);
const built = payloadFiles.filter((file) => file.built);

test("Git ignores the archives CI builds, and tracks none of them", () => {
  assert.deepEqual(
    payloadFiles.filter((file) => file.name === "bundle.tar.gz" && !file.built),
    [],
  );
  const paths = [...new Set(built.map((file) => file.path))];
  assert.ok(paths.length > 0);
  const git = (args, input) => spawnSync("git", args, { encoding: "utf8", input });
  const tracked = git(["ls-files", "-z", "--", ...paths]);
  assert.equal(tracked.status, 0, tracked.stderr);
  assert.equal(tracked.stdout, "");
  const ignored = git(["check-ignore", "--stdin"], paths.join("\n"));
  assert.deepEqual(ignored.stdout.trim().split("\n").toSorted(), paths.toSorted());
});

test("each built archive is reviewed by the same digest in the policy and in its package", () => {
  for (const { plugin, entry, target, sha256 } of built) {
    const { binary } = json(entry.package).package.lsp.distribution;
    assert.equal(sha256, binary[target].sha256, `${plugin} ${target}`);
  }
});

test("a release tag builds with the author's released CLI and retains the archives by commit", () => {
  const source = readFileSync("scripts/official_plugin_built.py", "utf8");
  assert.match(source, /"lsp": "\.github\/workflows\/lsp-catalog-qualification\.yml"/);
  const build = workflow("lsp-catalog-qualification.yml");
  assert.deepEqual(build.on.push, { tags: ["lsp-*-v*"] });
  assert.deepEqual(build.permissions, { contents: "read" });
  assert.match(build.env.CLI_MODE, /startsWith\(github\.ref, 'refs\/tags\/lsp-'\) && 'released'/);
  const pin = (name) => readFileSync(`scripts/${name}`, "utf8").match(/^CADENCR_.*$/gm);
  assert.deepEqual(pin("cli-qualification.env"), pin("official-plugin-author-cli.env"));

  const { steps } = build.jobs.reviewed;
  const compare = steps.findIndex((step) => step.run?.includes("reviewed.py"));
  const retain = steps.findIndex((step) => step.with?.name?.startsWith("official-plugin-built-"));
  assert.ok(compare !== -1 && compare < retain, "the digests are compared before the upload");
  assert.equal(steps[retain].if, "${{ env.LSP_TAG != '' }}");
  assert.equal(steps[retain].with.name, "official-plugin-built-${{ github.sha }}");
  assert.match(source, /f"official-plugin-built-\{commit\}"/);
});
