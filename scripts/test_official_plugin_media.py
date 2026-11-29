"""Listing-media header and rule tests; the vectors mirror registry-core's media tests."""
import struct
import unittest

from official_plugin_media import inspect, release_media, valid_caption
from official_plugin_pack import digest, json_bytes

TAG = "plugins/theme-ember/v1.0.0"
RELEASE = "https://github.com/merkr-software/CadencR/releases/download/plugins%2Ftheme-ember%2Fv1.0.0/"


def png(width, height, padding=0):
    return (b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", width, height)
            + bytes([8, 6, 0, 0, 0, 0, 0, 0, 0]) + bytes(padding))


def jpeg(width, height):
    return (bytes([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46, 0xFF, 0xFF, 0xC2, 0x00, 0x0B, 0x08])
            + struct.pack(">HH", height, width) + bytes([0x01, 0x01, 0x11, 0x00]))


def riff(chunk, data):
    return b"RIFF\0\0\0\0WEBP" + chunk + struct.pack("<I", len(data)) + data


def lossy(width, height):
    return riff(b"VP8 ", bytes([0x30, 0x01, 0x00, 0x9D, 0x01, 0x2A]) + struct.pack("<HH", width, height))


def lossless(width, height):
    return riff(b"VP8L", b"\x2f" + struct.pack("<I", (width - 1) | ((height - 1) << 14)))


def extended(width, height):
    return riff(b"VP8X", bytes(4) + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little"))


def entry(files):
    declared = {name: {"sha256": digest(data), "mode": "100644"} for name, data in files.items()}
    return {"kind": "theme", "id": "ember", "media": {"manifest": "plugins/media/theme-ember/media.json",
                                                      "files": declared}}


def media(manifest, images):
    files = dict(images, **{"media.json": json_bytes(manifest)})
    return release_media(entry(files), TAG, files)


class HeaderTests(unittest.TestCase):
    def test_reads_every_supported_header(self):
        self.assertEqual(inspect(png(512, 256)), ("image/png", 512, 256))
        self.assertEqual(inspect(jpeg(1600, 1000)), ("image/jpeg", 1600, 1000))
        self.assertEqual(inspect(lossy(800, 600)), ("image/webp", 800, 600))
        self.assertEqual(inspect(lossless(640, 480)), ("image/webp", 640, 480))
        self.assertEqual(inspect(extended(1920, 1080)), ("image/webp", 1920, 1080))

    def test_jpeg_skips_fill_bytes_and_standalone_markers(self):
        data = bytearray(jpeg(300, 200))
        data[8:8] = bytes([0xFF, 0xD0, 0xFF, 0x01])
        self.assertEqual(inspect(bytes(data)), ("image/jpeg", 300, 200))

    def test_refuses_svg_gif_truncated_and_zero_sized_images(self):
        for data in (b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"GIF89a\x01\x00\x01\x00",
                     png(10, 10)[:20], png(0, 10), bytes([0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02]),
                     bytes([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x01]), jpeg(10, 10)[:15],
                     b"RIFF\0\0\0\0WEBPVP8 ", lossless(4, 4)[:22], b"RIFF\0\0\0\0WEBPVP8Z", b""):
            with self.subTest(data=data[:16]), self.assertRaises(SystemExit):
                inspect(data)


class RuleTests(unittest.TestCase):
    manifest = {"schema_version": 1, "target": {"kind": "theme", "id": "ember"},
                "icon": {"path": "icon.png"},
                "gallery": [{"path": "shots/one.webp", "caption": "Conversation view"}, {"path": "two.jpeg"}]}
    images = {"icon.png": png(64, 64), "shots/one.webp": extended(1600, 1000), "two.jpeg": jpeg(8192, 10)}

    def test_assets_records_and_submission_are_bound_to_the_source_release(self):
        prepared = media(self.manifest, self.images)
        self.assertEqual(list(prepared.assets), ["media-icon.png", "media-gallery-1.webp", "media-gallery-2.jpg"])
        self.assertEqual(prepared.assets["media-gallery-1.webp"], self.images["shots/one.webp"])
        self.assertEqual(prepared.records[0], {"slot": "icon", "name": "media-icon.png",
                                               "sha256": digest(self.images["icon.png"]), "size": 33})
        self.assertEqual(prepared.submission["icon"], {
            "url": RELEASE + "media-icon.png", "sha256": digest(self.images["icon.png"]), "size": 33,
            "media_type": "image/png", "width": 64, "height": 64})
        first, second = prepared.submission["gallery"]
        self.assertEqual((first["caption"], first["url"]), ("Conversation view", RELEASE + "media-gallery-1.webp"))
        self.assertEqual((second["media_type"], second["width"], "caption" in second), ("image/jpeg", 8192, False))

    def test_icon_only_and_gallery_only_media(self):
        icon = dict(self.manifest)
        del icon["gallery"]
        self.assertNotIn("gallery", media(icon, {"icon.png": png(2048, 2048)}).submission)
        gallery = dict(self.manifest, gallery=[{"path": "two.jpeg"}])
        del gallery["icon"]
        self.assertEqual(list(media(gallery, {"two.jpeg": jpeg(10, 10)}).submission), ["gallery"])

    def test_limits(self):
        for name, data in (("icon.png", png(64, 63)), ("icon.png", png(63, 63)), ("icon.png", png(2049, 2049)),
                           ("icon.png", png(64, 64, 1024 * 1024)), ("two.jpeg", jpeg(8193, 10)),
                           ("shots/one.webp", png(1600, 1000)), ("icon.png", jpeg(64, 64))):
            with self.subTest(name=name, size=len(data)), self.assertRaises(SystemExit):
                media(self.manifest, dict(self.images, **{name: data}))
        self.assertEqual(media(self.manifest, dict(self.images, **{"icon.png": png(64, 64, 1024 * 1024 - 33)}))
                         .records[0]["size"], 1024 * 1024)

    def test_captions_follow_the_registry_rule(self):
        for caption in ("x", "Vue d'ensemble — éditeur", "日本語の説明", "x" * 160, " padded "):
            self.assertTrue(valid_caption(caption), caption)
        for caption in ("", "   ", "line\nbreak", "tab\there", "x" * 161, "\x7f", "\ud800", 1, None):
            self.assertFalse(valid_caption(caption), repr(caption))

    def test_closed_manifest_shapes(self):
        icon_caption = dict(self.manifest, icon={"path": "icon.png", "caption": "no"})
        for manifest in (dict(self.manifest, schema_version=2), dict(self.manifest, video=[]),
                         dict(self.manifest, target={"kind": "theme", "id": "graphite"}),
                         dict(self.manifest, gallery=[]), icon_caption,
                         dict(self.manifest, gallery=[{"path": "two.jpeg"}, {"path": "two.jpeg"}]),
                         dict(self.manifest, gallery=[{"path": "../two.jpeg"}]),
                         dict(self.manifest, gallery=[{"path": "two.jpeg", "alt": "no"}]),
                         {"schema_version": 1, "target": {"kind": "theme", "id": "ember"}}):
            with self.subTest(manifest=manifest), self.assertRaises(SystemExit):
                media(manifest, self.images)

    def test_reviewed_digests_and_manifest_file_set(self):
        files = dict(self.images, **{"media.json": json_bytes(self.manifest)})
        reviewed = entry(files)
        with self.assertRaises(SystemExit):
            release_media(reviewed, TAG, dict(files, **{"icon.png": png(65, 65)}))
        extra = dict(files, **{"spare.png": png(64, 64)})
        with self.assertRaises(SystemExit):
            release_media(entry(extra), TAG, extra)


if __name__ == "__main__":
    unittest.main()
