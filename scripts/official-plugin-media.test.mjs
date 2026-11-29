import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { fixture } from "./official-plugin-fixtures.mjs";
import { fixture as authorFixture, useRealPreparer } from "./official-plugin-author-fixtures.mjs";
import { lspFixture, lspTag } from "./official-plugin-lsp-fixtures.mjs";
import {
  addMedia,
  defaultImages,
  jpeg,
  png,
  svg,
  webp,
} from "./official-plugin-media-fixtures.mjs";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const zero = "0".repeat(64);
const download = "https://github.com/merkr-software/CadencR/releases/download/";
const read = (output, name) => readFileSync(join(output, name));
const json = (output, name) => JSON.parse(read(output, name));

function assertSameOutput(a, b) {
  assert.deepEqual(readdirSync(a).sort(), readdirSync(b).sort());
  for (const name of readdirSync(a)) assert.deepEqual(read(a, name), read(b, name), name);
}

// cli/v0.15.9 is the last released CLI whose submission validators predate listing media.
const lastPreMediaCli = [0, 15, 9];
const pinnedCli = (path) =>
  /^CADENCR_RELEASE_VERSION=(\d+)\.(\d+)\.(\d+)/m
    .exec(readFileSync(path, "utf8"))
    .slice(1)
    .map(Number);
const newer = (a, b) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;

test("checked-in media declarations require a media-capable pinned CLI and reviewed digests", () => {
  const policy = JSON.parse(readFileSync("plugins/release-policy.json"));
  const declared = Object.values(policy.plugins).filter((entry) => "media" in entry);
  if (declared.length > 0)
    for (const pin of [
      "tooling/marketplace-registry/ci/released-cli.env",
      "scripts/cli-qualification.env",
    ])
      assert.ok(newer(pinnedCli(pin), lastPreMediaCli), `${pin} predates listing media`);
  for (const entry of declared)
    for (const [name, { sha256 }] of Object.entries(entry.media.files))
      assert.equal(hash(readFileSync(join(dirname(entry.media.manifest), name))), sha256, name);
});

test("header sniffing, limits and captions mirror registry-core", () => {
  const result = spawnSync("python3", ["-B", "scripts/test_official_plugin_media.py"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("media is opt-in: undeclared media sources leave every output byte for byte unchanged", (t) => {
  for (const kind of ["theme", "provider", "tab"]) {
    const f = fixture(t, kind);
    const before = f.run();
    assert.equal(before.status, 0, before.stderr);
    addMedia(f, defaultImages(), { declare: false });
    const after = f.run();
    assert.equal(after.status, 0, after.stderr);
    assertSameOutput(before.output, after.output);
    assert.equal("media" in json(after.output, "release.json"), false);
    assert.equal("media" in json(after.output, "submission.json"), false);
    assert.equal(
      readdirSync(after.output).some((name) => name.startsWith("media-")),
      false,
    );
  }
});

for (const kind of ["theme", "provider", "tab"]) {
  test(`${kind}: reviewed media become source-release assets bound in every output`, (t) => {
    const f = fixture(t, kind);
    const images = defaultImages();
    addMedia(f, images);
    const a = f.run();
    const b = f.run();
    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);
    assertSameOutput(a.output, b.output);
    const release = json(a.output, "release.json");
    const names = ["media-icon.png", "media-gallery-1.webp", "media-gallery-2.jpg"];
    assert.deepEqual(
      release.media,
      images.map((image, index) => ({
        slot: index === 0 ? "icon" : `gallery-${index}`,
        name: names[index],
        sha256: hash(image.bytes),
        size: image.bytes.length,
      })),
    );
    for (const [index, image] of images.entries())
      assert.deepEqual(read(a.output, names[index]), Buffer.from(image.bytes));
    assert.deepEqual(
      readdirSync(a.output).sort(),
      [
        ...release.archives.map(({ name }) => name),
        ...names,
        "SHA256SUMS",
        "package.json",
        "release.json",
        "submission.json",
      ].sort(),
    );
    assert.equal(
      read(a.output, "SHA256SUMS").toString(),
      [...release.archives, ...release.media].map((x) => `${x.sha256}  ${x.name}\n`).join(""),
    );
    const base = `${download}plugins%2F${f.plugin}%2Fv${f.version}/`;
    const submission = json(a.output, "submission.json");
    const image = (index, media_type, width, height) => ({
      url: base + names[index],
      sha256: hash(images[index].bytes),
      size: images[index].bytes.length,
      media_type,
      width,
      height,
    });
    assert.deepEqual(submission.media, {
      icon: image(0, "image/png", 256, 256),
      gallery: [
        { ...image(1, "image/webp", 1600, 1000), caption: "Conversation view" },
        image(2, "image/jpeg", 1280, 800),
      ],
    });
    // Archives and media share the source tag release, as the registry requires.
    for (const archive of release.archives)
      assert.match(JSON.stringify(submission.package), new RegExp(base + archive.name));
    assert.deepEqual(json(a.output, "package.json"), submission.package);
    assert.equal(read(a.output, "release.json").includes(f.root), false);
  });
}

test("icon-only media and flat LSP tags produce canonical release URLs", (t) => {
  const f = lspFixture(t);
  addMedia(f, [{ slot: "icon", path: "logo.jpg", bytes: jpeg(512, 512) }]);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const { media } = json(result.output, "submission.json");
  assert.deepEqual(Object.keys(media), ["icon"]);
  assert.equal(media.icon.url, `${download}${lspTag}/media-icon.jpg`);
  assert.deepEqual(
    json(result.output, "release.json").media.map(({ name }) => name),
    ["media-icon.jpg"],
  );
});

const gallery = (count) =>
  Array.from({ length: count }, (_, index) => ({
    slot: "gallery",
    path: `shot-${index}.png`,
    bytes: png(100 + index, 100),
  }));
const icon = (bytes, path = "icon.png") => [{ slot: "icon", path, bytes }];
const rejections = {
  "reviewed digest mismatch": [
    /media content mismatch/,
    (m) => m.replace("icon.png", png(256, 256, 1), false),
  ],
  "SVG icon": [/readable dimensions/, null, icon(svg, "icon.svg")],
  "SVG bytes behind a PNG name": [/readable dimensions/, (m) => m.replace("icon.png", svg)],
  "GIF gallery image": [
    /readable dimensions/,
    (m) => m.replace("gallery-1.webp", Buffer.from("GIF89a\x10\0\x10\0")),
  ],
  "type and extension disagree": [
    /extension does not match/,
    (m) => m.replace("gallery-1.webp", png(800, 600)),
  ],
  "oversized icon": [
    /icon exceeds 1 MiB/,
    (m) => m.replace("icon.png", png(256, 256, 1024 * 1024)),
  ],
  "oversized gallery image": [
    /exceeds preparation limit/,
    (m) =>
      m.replace("gallery-1.webp", Buffer.concat([webp(800, 600), Buffer.alloc(8 * 1024 * 1024)])),
  ],
  "gallery image above 8192 px": [
    /at most 8192/,
    (m) => m.replace("gallery-1.webp", webp(9000, 600)),
  ],
  "non-square icon": [/square/, (m) => m.replace("icon.png", png(512, 256))],
  "icon below 64 px": [/square/, (m) => m.replace("icon.png", png(32, 32))],
  "icon above 2048 px": [/square/, (m) => m.replace("icon.png", png(4096, 4096))],
  "nine gallery images": [/1 to 8 images/, null, gallery(9)],
  "blank caption": [/caption/, (m) => (m.manifest.gallery[0].caption = "   ")],
  "control character in caption": [/caption/, (m) => (m.manifest.gallery[0].caption = "a\nb")],
  "161 character caption": [/caption/, (m) => (m.manifest.gallery[0].caption = "x".repeat(161))],
  "caption on the icon": [
    /icon must declare only its path/,
    (m) => (m.manifest.icon.caption = "logo"),
  ],
  "manifest path escape": [
    /invalid reviewed source path/,
    (m) => (m.manifest.gallery[0].path = "../theme-x/a.webp"),
  ],
  "policy path escape": [
    /invalid reviewed source path/,
    (m) => (m.files["../graphite/theme.json"] = m.files["icon.png"]),
  ],
  "manifest outside the plugin's media directory": [
    /invalid reviewed media declaration/,
    (m) => (m.declaration.manifest = "plugins/themes/graphite/media.json"),
  ],
  "symlinked image": [
    /non-regular file/,
    (m, f) => (f.modes[`${m.directory}/icon.png`] = "120000"),
  ],
  "executable image": [
    /non-regular file/,
    (m, f) => (f.modes[`${m.directory}/icon.png`] = "100755"),
  ],
  "executable reviewed mode": [
    /invalid reviewed media file/,
    (m) => (m.files["icon.png"].mode = "100755"),
  ],
  "unreviewed extra media file": [
    /missing or extra/,
    (m, f) => (f.files[`${m.directory}/notes.txt`] = "x"),
  ],
  "missing reviewed image": [
    /missing or extra/,
    (m, f) => delete f.files[`${m.directory}/gallery-2.jpeg`],
  ],
  "reviewed image the manifest omits": [
    /differ from the media manifest/,
    (m) => m.manifest.gallery.pop(),
  ],
  "duplicate image path": [
    /distinct files/,
    (m) => (m.manifest.gallery[1].path = "gallery-1.webp"),
  ],
  "another plugin's target": [/manifest or target/, (m) => (m.manifest.target.id = "ember")],
  "unknown manifest field": [/manifest or target/, (m) => (m.manifest.video = [])],
  "unknown declaration field": [
    /invalid reviewed media declaration/,
    (m) => (m.declaration.closed_directories = ["."]),
  ],
  "no icon or gallery": [
    /manifest or target/,
    (m) => delete m.manifest.icon && delete m.manifest.gallery,
  ],
};

test("invalid media fails closed before the CLI runs and leaves no output", (t) => {
  for (const [label, [message, mutate, images]] of Object.entries(rejections)) {
    const f = fixture(t);
    const media = addMedia(f, images ?? defaultImages());
    if (mutate) {
      mutate(media, f);
      media.commit();
    }
    const result = f.run();
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, message, label);
    assert.equal(existsSync(result.output), false, label);
    assert.equal(existsSync(join(f.root, "calls")), false, `${label}: CLI never ran`);
  }
});

test("author request uploads reviewed media after the archives and binds their bytes", (t) => {
  for (const kind of ["theme", "provider"]) {
    const author = authorFixture(t);
    author.approve();
    const source = fixture(t, kind);
    source.policy.publication = "APPROVED";
    const media = addMedia(source);
    useRealPreparer(author, source);
    const tag = `plugins/${source.plugin}/v${source.version}`;
    const inspected = author.stage(zero, tag);
    assert.equal(inspected.status, 0, inspected.stderr);
    const request = json(inspected.output, "request.json");
    const additional = request.additional_archives.map(({ name }) => name);
    assert.deepEqual(additional.slice(-3), [
      "media-icon.png",
      "media-gallery-1.webp",
      "media-gallery-2.jpg",
    ]);
    assert.equal(additional.length, kind === "provider" ? 4 : 3);
    for (const asset of request.additional_archives) {
      const bytes = read(inspected.output, asset.name);
      assert.deepEqual([asset.size, asset.sha256], [bytes.length, hash(bytes)]);
    }
    const confirmed = author.stage(inspected.stdout.trim(), tag);
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.equal(confirmed.stdout, inspected.stdout);
    media.replace("icon.png", png(512, 512));
    useRealPreparer(author, source);
    assert.match(
      author.stage(inspected.stdout.trim(), tag).stderr,
      /AUTHOR_REQUEST_DIGEST_MISMATCH/,
    );
  }
});

// The mocked preparer writes `files` and a release.json `media` receipt: a name
// is bound to its written bytes, an object is recorded as given.
function mockMediaPreparer(f, files, media) {
  writeFileSync(join(f.root, "mock-media.json"), JSON.stringify({ files, media }));
  writeFileSync(
    join(f.root, "scripts/official-plugin-release.sh"),
    `#!/bin/sh
python3 - "$5" '${f.root}/mock-media.json' <<'MOCK'
import pathlib,json,hashlib,sys
p=pathlib.Path(sys.argv[1]);p.mkdir();plan=json.loads(pathlib.Path(sys.argv[2]).read_text())
for name,text in dict(plan['files'],**{'theme.tar.gz':'archive','package.json':'{}','submission.json':'{}','SHA256SUMS':'sums'}).items(): (p/name).write_text(text)
def asset(name):
 b=(p/name).read_bytes();return {'name':name,'size':len(b),'sha256':hashlib.sha256(b).hexdigest()}
release={'schema_version':2,'archives':[dict(asset('theme.tar.gz'),target='theme')],'package':asset('package.json')}
if plan['media'] is not None: release['media']=[dict(asset(r),slot='icon') if isinstance(r,str) else r for r in plan['media']]
(p/'release.json').write_text(json.dumps(release))
MOCK
`,
  );
}

test("author stage rejects unbound, unsafe, empty or unlisted media receipts", (t) => {
  const valid = authorFixture(t);
  valid.approve();
  mockMediaPreparer(valid, { "media-icon.png": "icon" }, ["media-icon.png"]);
  const staged = valid.stage();
  assert.equal(staged.status, 0, staged.stderr);
  const request = json(staged.output, "request.json");
  assert.deepEqual(
    request.additional_archives.map(({ name }) => name),
    ["media-icon.png"],
  );
  const unbound = { slot: "icon", name: "media-icon.png", size: 4, sha256: zero };
  for (const [files, media, code] of [
    [{ "media-icon.png": "icon" }, [unbound], /AUTHOR_ASSET_INVALID/],
    [{}, [unbound], /AUTHOR_STAGE_FAILED/],
    [{ "media-icon.png": "icon" }, ["media-icon.png", "media-icon.png"], /AUTHOR_ASSET_INVALID/],
    [{ "media-icon.svg": "<svg/>" }, ["media-icon.svg"], /AUTHOR_ASSET_INVALID/],
    [{ "media-gallery-9.png": "x" }, ["media-gallery-9.png"], /AUTHOR_ASSET_INVALID/],
    [{}, [], /AUTHOR_ASSET_INVALID/],
    [{ "media-icon.png": "icon" }, null, /AUTHOR_EXTRA_CONTENT/],
    [
      { "media-icon.png": "icon", "media-gallery-1.png": "x" },
      ["media-icon.png"],
      /AUTHOR_EXTRA_CONTENT/,
    ],
  ]) {
    const f = authorFixture(t);
    f.approve();
    mockMediaPreparer(f, files, media);
    assert.match(f.stage().stderr, code, JSON.stringify({ files, media }));
  }
});

test(
  "reviewed media pass the shared Rust submission and publication validators",
  { skip: !process.env.CADENCR_OFFICIAL_PLUGIN_TEST_CLI },
  (t) => {
    const cli = realpathSync(process.env.CADENCR_OFFICIAL_PLUGIN_TEST_CLI);
    const f = fixture(t, "theme", cli);
    addMedia(f);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    const check = spawnSync(
      cli,
      ["registry", "validate-submission", join(result.output, "submission.json")],
      {
        encoding: "utf8",
      },
    );
    assert.equal(check.status, 0, check.stderr);
  },
);
