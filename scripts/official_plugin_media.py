"""Listing media (icon and gallery) for an official plugin release.

Images are reviewed Git blobs and inert data: nothing is decoded or executed.
Format and dimensions come from the file header only: an early refusal before
any release asset is written, and the only check a preparer pinned to a CLI
without `registry inspect-media` can make. The Rust validation
(`packages/registry-core/src/media/image.rs`) stays the authority: registry
staging verifies every mirrored image with it, and the pinned CLI's
`plan-publication` stays the authority on the submission this produces.
"""
import contextlib
import re
import unicodedata
from collections import namedtuple

from official_plugin_git import read_blobs, tracked_tree
from official_plugin_pack import digest, fail, parse_json, relative, release_url

MANIFEST = "media.json"
MAX_MANIFEST = 64 * 1024
MAX_ICON = 1024 * 1024
MAX_GALLERY = 8 * 1024 * 1024
MAX_GALLERY_IMAGES = 8
MAX_DIMENSION = 8192
ICON_DIMENSIONS = range(64, 2049)
MAX_CAPTION = 160
# Bounds for the one Git batch that reads the manifest and every image.
MEDIA_FILE = MAX_GALLERY
MEDIA_TREE = MAX_MANIFEST + MAX_ICON + MAX_GALLERY_IMAGES * MAX_GALLERY
# Media type -> (canonical asset extension, accepted source extensions). Never SVG.
TYPES = {"image/png": ("png", (".png",)), "image/jpeg": ("jpg", (".jpg", ".jpeg")),
         "image/webp": ("webp", (".webp",))}
FILE_DECLARATION = {"sha256", "mode"}
# assets: release asset name -> bytes; records: release.json receipt; submission: `media`.
Media = namedtuple("Media", "assets records submission")


def directory_of(plugin):
    return "plugins/media/" + plugin


def _uint(data, at, size, order):
    if at < 0 or at + size > len(data):
        raise IndexError("truncated image header")
    return int.from_bytes(data[at:at + size], order)


def _png(data):
    if _uint(data, 8, 4, "big") != 13 or data[12:16] != b"IHDR":
        return None
    return _uint(data, 16, 4, "big"), _uint(data, 20, 4, "big")


def _jpeg(data):
    """Walk marker segments to the first start-of-frame, exactly as Rust does."""
    at = 2
    while True:
        while data[at] == 0xFF and data[at + 1] == 0xFF:
            at += 1
        if data[at] != 0xFF:
            return None
        marker = data[at + 1]
        if marker == 0x01 or 0xD0 <= marker <= 0xD7:
            at += 2
            continue
        if marker in (0xD9, 0xDA):
            return None
        length = _uint(data, at + 2, 2, "big")
        if length < 2:
            return None
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            return _uint(data, at + 7, 2, "big"), _uint(data, at + 5, 2, "big")
        at += 2 + length


def _webp(data):
    chunk = data[12:16]
    if chunk == b"VP8 ":
        if data[23:26] != b"\x9d\x01\x2a":
            return None
        return _uint(data, 26, 2, "little") & 0x3FFF, _uint(data, 28, 2, "little") & 0x3FFF
    if chunk == b"VP8L":
        if data[20] != 0x2F:
            return None
        bits = _uint(data, 21, 4, "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if chunk == b"VP8X":
        return _uint(data, 24, 3, "little") + 1, _uint(data, 27, 3, "little") + 1
    return None


def inspect(data):
    """The media type, width and height a PNG, JPEG or WebP header declares."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        media_type, read = "image/png", _png
    elif data.startswith(b"\xff\xd8\xff"):
        media_type, read = "image/jpeg", _jpeg
    elif len(data) >= 12 and data[0:4] == b"RIFF" and data[8:12] == b"WEBP":
        media_type, read = "image/webp", _webp
    else:
        media_type, read = None, None
    try:
        dimensions = read(data) if read else None
    except IndexError:
        dimensions = None
    if not dimensions or not all(dimensions):
        fail("media must be a PNG, JPEG or WebP image with readable dimensions")
    return media_type, dimensions[0], dimensions[1]


def valid_caption(caption):
    # Same rule as Rust: not blank, at most 160 characters, no control characters.
    return (isinstance(caption, str) and caption.strip() != "" and len(caption) <= MAX_CAPTION
            and not any(unicodedata.category(char) in ("Cc", "Cs") for char in caption))


def media_objects(entry, plugin, tree):
    """Check the policy's reviewed media declaration against the source tree.

    Returns the Git batch objects to read: the manifest and every image.
    """
    declaration = entry["media"]
    directory = directory_of(plugin)
    if (not isinstance(declaration, dict) or set(declaration) != {"manifest", "files"}
            or declaration["manifest"] != directory + "/" + MANIFEST):
        fail("invalid reviewed media declaration")
    files = declaration["files"]
    if (not isinstance(files, dict) or MANIFEST not in files
            or not 2 <= len(files) <= 2 + MAX_GALLERY_IMAGES):
        fail("invalid reviewed media file allowlist")
    for name, reviewed in files.items():
        relative(name)
        if (not isinstance(reviewed, dict) or set(reviewed) != FILE_DECLARATION
                or reviewed["mode"] != "100644" or not isinstance(reviewed["sha256"], str)
                or not re.fullmatch("[0-9a-f]{64}", reviewed["sha256"])):
            fail("invalid reviewed media file")
    # Closed directory: unreviewed media source fails instead of being skipped.
    if set(tree) != set(files):
        fail("reviewed media contains missing or extra source content")
    for name in sorted(files):
        if tree[name][:2] != ("100644", "blob"):
            fail("unreviewed media mode or non-regular file")
    return [(name, tree[name][2]) for name in sorted(files)]


def _manifest(data, entry):
    manifest = parse_json(data)
    if (not isinstance(manifest, dict) or manifest.get("schema_version") != 1
            or set(manifest) - {"schema_version", "target", "icon", "gallery"}
            or manifest.get("target") != {"kind": entry["kind"], "id": entry["id"]}
            or not {"icon", "gallery"} & set(manifest)):
        fail("invalid media manifest or target")
    slots = []
    if "icon" in manifest:
        icon = manifest["icon"]
        if not isinstance(icon, dict) or set(icon) != {"path"}:
            fail("media icon must declare only its path")
        slots.append(("icon", icon["path"], None))
    if "gallery" in manifest:
        gallery = manifest["gallery"]
        if not isinstance(gallery, list) or not 1 <= len(gallery) <= MAX_GALLERY_IMAGES:
            fail("media gallery must list 1 to 8 images")
        for position, image in enumerate(gallery, 1):
            if (not isinstance(image, dict) or "path" not in image
                    or set(image) - {"path", "caption"}):
                fail("media gallery image must declare its path and optional caption")
            if "caption" in image and not valid_caption(image["caption"]):
                fail("media caption must be 1 to 160 printable characters")
            slots.append(("gallery-" + str(position), image["path"], image.get("caption")))
    paths = [relative(path) for _, path, _ in slots]
    if len(set(paths)) != len(paths) or MANIFEST in paths:
        fail("media images must be distinct files")
    return slots


def _image(slot, path, data, tag):
    media_type, width, height = inspect(data)
    extension, sources = TYPES[media_type]
    if not path.endswith(sources):
        fail("media file extension does not match its image type")
    if slot == "icon":
        if len(data) > MAX_ICON:
            fail("media icon exceeds 1 MiB")
        if width != height or width not in ICON_DIMENSIONS:
            fail("media icon must be square, between 64 and 2048 pixels")
    elif len(data) > MAX_GALLERY:
        fail("media gallery image exceeds 8 MiB")
    if width > MAX_DIMENSION or height > MAX_DIMENSION:
        fail("media width and height must be at most 8192 pixels")
    name = "media-" + slot + "." + extension
    image = {"url": release_url(tag, name), "sha256": digest(data), "size": len(data),
             "media_type": media_type, "width": width, "height": height}
    return name, image


def prepare_media(repo, commit, entry, plugin, tag):
    """Listing media of `entry` (kind, id, reviewed `media`) at `commit`, or None without one."""
    if "media" not in entry:
        return None
    objects = media_objects(entry, plugin, tracked_tree(repo, commit, directory_of(plugin)))
    with contextlib.closing(read_blobs(repo, objects, max_file=MEDIA_FILE, max_tree=MEDIA_TREE)) as blobs:
        return release_media(entry, tag, dict(blobs))


def release_media(entry, tag, blobs):
    """Release assets, receipt records and submission `media` from reviewed blobs."""
    files = entry["media"]["files"]
    for name, data in blobs.items():
        if digest(data) != files[name]["sha256"]:
            fail("reviewed media content mismatch")
    if len(blobs[MANIFEST]) > MAX_MANIFEST:
        fail("media manifest exceeds preparation limit")
    slots = _manifest(blobs[MANIFEST], entry)
    if {path for _, path, _ in slots} | {MANIFEST} != set(files):
        fail("reviewed media files differ from the media manifest")
    assets, records, submission = {}, [], {}
    for slot, path, caption in slots:
        name, image = _image(slot, path, blobs[path], tag)
        assets[name] = blobs[path]
        records.append({"slot": slot, "name": name, "sha256": image["sha256"], "size": image["size"]})
        if slot == "icon":
            submission["icon"] = image
        else:
            submission.setdefault("gallery", []).append(
                image if caption is None else dict(image, caption=caption))
    return Media(assets, records, submission)
