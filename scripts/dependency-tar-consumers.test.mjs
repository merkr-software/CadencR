import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

// tar 8 replaced the stream API of tar 7. These tests drive the two packaging
// consumers that still declare tar 7 (app-builder-lib, node-gyp) on tar 8.
const require = createRequire(new URL("../packages/desktop/package.json", import.meta.url));
const builderRequire = createRequire(require.resolve("app-builder-lib/package.json"));
// @electron/rebuild does not export its package.json; resolve from its entry point.
const rebuildRequire = createRequire(builderRequire.resolve("@electron/rebuild"));
const nodeGypBin = join(
  rebuildRequire.resolve("node-gyp/package.json"),
  "..",
  "bin",
  "node-gyp.js",
);
const tar = builderRequire("tar");
const run = promisify(execFile);
const VERSION = "22.0.0";

function scratch(context) {
  const root = mkdtempSync(join(tmpdir(), "cadencr-tar-consumers-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function headersTarball(root) {
  const top = `node-v${VERSION}`;
  mkdirSync(join(root, "headers", top, "include", "node"), { recursive: true });
  writeFileSync(join(root, "headers", top, "include", "node", "node.h"), "// node.h\n");
  writeFileSync(join(root, "headers", top, "include", "node", "common.gypi"), "{}\n");
  writeFileSync(join(root, "headers", top, "README.md"), "not a header\n");
  const file = join(root, `node-v${VERSION}-headers.tar.gz`);
  await tar.create({ file, gzip: true, cwd: join(root, "headers") }, [top]);
  return file;
}

function assertHeadersInstalled(devdir) {
  const include = join(devdir, VERSION, "include", "node");
  assert.equal(readFileSync(join(include, "node.h"), "utf8"), "// node.h\n");
  assert.equal(existsSync(join(include, "common.gypi")), true);
  assert.equal(existsSync(join(devdir, VERSION, "README.md")), false);
  assert.equal(existsSync(join(devdir, VERSION, "installVersion")), true);
}

test("app-builder-lib writes a portable, prefixed tar archive with tar 8", async (context) => {
  const root = scratch(context);
  const app = join(root, "app");
  mkdirSync(join(app, "resources"), { recursive: true });
  writeFileSync(join(app, "resources", "app.txt"), "payload\n");
  const { tar: archiveTar } = builderRequire("app-builder-lib/out/targets/archive");
  const outFile = join(root, "Cadencr-1.0.0.tar.gz");
  let temp = 0;
  const tempDirManager = {
    getTempFile: async ({ suffix }) => join(root, `temp-${temp++}${suffix}`),
  };

  await archiveTar({
    compression: "store",
    format: "tar.gz",
    outFile,
    dirToArchive: app,
    isMacApp: false,
    tempDirManager,
  });

  const entries = [];
  // tar 8 reads an entry's body only while that entry is current.
  await tar.list({
    file: outFile,
    onEntry: async (entry) => {
      const text = entry.path.endsWith("app.txt") ? await entry.text() : null;
      entries.push({ path: entry.path, uid: entry.uid, uname: entry.uname, text });
    },
  });
  const file = entries.find((entry) => entry.path === "Cadencr-1.0.0/resources/app.txt");
  assert.ok(file, `missing payload in ${entries.map((entry) => entry.path).join(", ")}`);
  // `portable` leaves the owner out of each header.
  assert.ok(!file.uid && !file.uname, `owner kept: ${file.uid} ${file.uname}`);
  assert.equal(file.text, "payload\n");
});

test("node-gyp installs headers from a local tarball with tar 8", async (context) => {
  const root = scratch(context);
  const tarball = await headersTarball(root);
  const devdir = join(root, "devdir");
  await run(process.execPath, [
    nodeGypBin,
    "install",
    `--target=${VERSION}`,
    `--tarball=${tarball}`,
    `--devdir=${devdir}`,
  ]);
  assertHeadersInstalled(devdir);
});

test("node-gyp streams downloaded headers into tar 8 and checks their sum", async (context) => {
  const root = scratch(context);
  const tarball = await headersTarball(root);
  const bytes = readFileSync(tarball);
  const sum = createHash("sha256").update(bytes).digest("hex");
  const files = {
    [`/v${VERSION}/node-v${VERSION}-headers.tar.gz`]: bytes,
    [`/v${VERSION}/SHASUMS256.txt`]: `${sum}  node-v${VERSION}-headers.tar.gz\n`,
  };
  const server = createServer((request, response) => {
    const body = files[request.url];
    response.writeHead(body ? 200 : 404);
    response.end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const devdir = join(root, "devdir");

  await run(process.execPath, [
    nodeGypBin,
    "install",
    `--target=${VERSION}`,
    `--dist-url=http://127.0.0.1:${server.address().port}`,
    `--devdir=${devdir}`,
  ]);
  assertHeadersInstalled(devdir);
});
