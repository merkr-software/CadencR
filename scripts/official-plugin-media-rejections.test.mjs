import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./official-plugin-fixtures.mjs";
import { addMedia, defaultImages, png, svg, webp } from "./official-plugin-media-fixtures.mjs";

// Each rejection runs the full preparer in a fresh directory. Keep this matrix
// independent so Node can run it alongside the successful publication cases.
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
