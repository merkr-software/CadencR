import { createHash } from "node:crypto";

const hash = (data) => createHash("sha256").update(data).digest("hex");

// Minimal image headers, the same shapes the registry-core media tests read.
export function png(width, height, padding = 0) {
  const bytes = Buffer.alloc(33 + padding);
  Buffer.from("\x89PNG\r\n\x1a\n", "latin1").copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.set([8, 6], 24);
  return bytes;
}

export function jpeg(width, height) {
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xff, 0xc2]);
  const frame = Buffer.alloc(10);
  frame.writeUInt16BE(11, 0);
  frame[2] = 8;
  frame.writeUInt16BE(height, 3);
  frame.writeUInt16BE(width, 5);
  frame.set([0x01, 0x01, 0x11], 7);
  return Buffer.concat([bytes, frame, Buffer.from([0x00])]);
}

/** Extended (`VP8X`) WebP header of `width` × `height`. */
export function webp(width, height) {
  const data = Buffer.alloc(10);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8X", "latin1"), size, data]);
}

export const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");

/** The default reviewed media: a square PNG icon and two captioned gallery images. */
export const defaultImages = () => [
  { slot: "icon", path: "icon.png", bytes: png(256, 256) },
  {
    slot: "gallery",
    path: "gallery-1.webp",
    bytes: webp(1600, 1000),
    caption: "Conversation view",
  },
  { slot: "gallery", path: "gallery-2.jpeg", bytes: jpeg(1280, 800) },
];

/**
 * Track `plugins/media/<plugin>/` (manifest + images) in the fixture's Git
 * objects and, unless `declare` is false, review it in the policy entry.
 * Returns helpers to change the source after the fact.
 */
export function addMedia(f, images = defaultImages(), { declare = true } = {}) {
  const directory = `plugins/media/${f.plugin}`;
  for (const key of Object.keys(f.files)) if (key.startsWith(`${directory}/`)) delete f.files[key];
  const manifest = { schema_version: 1, target: { kind: f.entry.kind, id: f.entry.id } };
  const files = {};
  for (const image of images) {
    f.files[`${directory}/${image.path}`] = { base64: Buffer.from(image.bytes).toString("base64") };
    files[image.path] = { sha256: hash(image.bytes), mode: "100644" };
    if (image.slot === "icon") manifest.icon = { path: image.path };
    else
      (manifest.gallery ??= []).push(
        image.caption === undefined
          ? { path: image.path }
          : { path: image.path, caption: image.caption },
      );
  }
  const declaration = { manifest: `${directory}/media.json`, files };
  const commit = () => {
    const bytes = JSON.stringify(manifest);
    f.files[`${directory}/media.json`] = bytes;
    files["media.json"] = { sha256: hash(bytes), mode: "100644" };
    if (declare) f.entry.media = declaration;
    f.files["plugins/release-policy.json"] = JSON.stringify(f.policy);
    f.save();
  };
  commit();
  /** Replace a tracked image's bytes; `review` also updates its reviewed digest. */
  const replace = (path, bytes, review = true) => {
    f.files[`${directory}/${path}`] = { base64: Buffer.from(bytes).toString("base64") };
    if (review) files[path] = { sha256: hash(bytes), mode: "100644" };
    commit();
  };
  return { directory, manifest, declaration, files, commit, replace };
}
