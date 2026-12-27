"""Security-boundary checks for upstream acquisition and deterministic overlays."""
import io
import hashlib
from pathlib import Path
import tarfile
import tempfile
import unittest

from unittest.mock import patch

import node_acquire
from node_acquire import acquire_locked, unpack, relative
from node_overlay import archive_bytes, source_bindings


def archive(members):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as stream:
        for name, data, kind in members:
            member = tarfile.TarInfo(name)
            member.type = kind
            member.size = len(data)
            stream.addfile(member, io.BytesIO(data))
    return output.getvalue()


class NodeAcquisitionTest(unittest.TestCase):
    def test_safe_historical_npm_top_directory_and_empty_file(self):
        data = archive([("estree/package.json", b'{"name":"@types/estree","version":"1.0.0"}', tarfile.REGTYPE),
                        ("estree/empty", b"", tarfile.REGTYPE)])
        with tempfile.TemporaryDirectory() as directory:
            files, expanded, metadata = unpack(data, Path(directory))
            self.assertEqual(metadata["name"], "@types/estree")
            self.assertEqual(next(file for file in files if file["path"] == "empty")["size"], 0)
            self.assertEqual(expanded, sum(file["size"] for file in files))

    def test_rejects_traversal_links_duplicate_members_and_mixed_roots(self):
        cases = [[("package/../escape", b"x", tarfile.REGTYPE)],
                 [("package/link", b"", tarfile.SYMTYPE)],
                 [("package/a", b"a", tarfile.REGTYPE), ("package/a", b"a", tarfile.REGTYPE)],
                 [("package/a", b"a", tarfile.REGTYPE), ("another/b", b"b", tarfile.REGTYPE)]]
        for members in cases:
            with self.subTest(members=members), tempfile.TemporaryDirectory() as directory:
                with self.assertRaises(ValueError):
                    unpack(archive(members), Path(directory))

    def test_a_reviewed_lock_rebuilds_its_tree_and_refuses_any_other_npm_content(self):
        packages = {".": {"package.json": b'{"name":"server","version":"1.0.0"}', "lib/cli.js": b"inert"},
                    "node_modules/dependency": {"package.json": b'{"name":"dependency","version":"2.0.0"}'}}
        tarballs, sources = {}, []
        for destination, contents in packages.items():
            data = archive([("package/" + name, value, tarfile.REGTYPE) for name, value in contents.items()])
            name = "server" if destination == "." else "dependency"
            url = f"https://registry.npmjs.org/{name}/-/{name}.tgz"
            tarballs[url] = data
            sources.append({"name": name, "version": "1.0.0" if destination == "." else "2.0.0", "url": url,
                            "sha256": hashlib.sha256(data).hexdigest(), "destination": destination,
                            "expanded_size": sum(map(len, contents.values())),
                            "files": [{"path": path, "sha256": hashlib.sha256(value).hexdigest(), "size": len(value),
                                       "mode": "100644"} for path, value in contents.items()]})
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(node_acquire, "fetch", side_effect=lambda url, maximum: tarballs[url]) as fetch:
            root = Path(directory)
            (root / "cache").mkdir()
            for tree in ("first", "second"):
                acquire_locked({"sources": sources}, root / tree, root / "cache")
                self.assertEqual({path.relative_to(root / tree).as_posix(): path.read_bytes()
                                  for path in (root / tree).rglob("*") if path.is_file()},
                                 {"package.json": packages["."]["package.json"], "lib/cli.js": b"inert",
                                  "node_modules/dependency/package.json":
                                      packages["node_modules/dependency"]["package.json"]})
            self.assertEqual(fetch.call_count, 2)
            for index, (field, value) in enumerate((("sha256", "0" * 64), ("version", "1.0.1"), ("expanded_size", 1),
                                                    ("files", sources[0]["files"][:1]))):
                with self.subTest(field=field), self.assertRaises(ValueError):
                    acquire_locked({"sources": [{**sources[0], field: value}]}, root / f"refused-{index}", root / "cache")

    def test_runtime_dollar_and_dotfiles_are_safe_but_dot_segments_are_not(self):
        relative("lib/common/protocol.$.js")
        relative(".config/value.json")
        for value in ["a/../b", "a/./b", "/absolute", "a//b", "a\\b"]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                relative(value)

    def test_reviewed_overlay_archive_bytes_are_deterministic(self):
        first = archive_bytes({"server.mjs": b"export {};\n", "LICENSE": b"License\n"})
        second = archive_bytes({"LICENSE": b"License\n", "server.mjs": b"export {};\n"})
        self.assertEqual(first, second)
        with tarfile.open(fileobj=io.BytesIO(first), mode="r:gz") as stream:
            self.assertEqual(stream.getnames(), ["package/LICENSE", "package/server.mjs"])
            self.assertTrue(all(member.mtime == 0 and member.mode == 0o644 for member in stream))

    def test_each_overlay_url_binds_exact_raw_file_bytes(self):
        contents = {"server.mjs": b"export {};\n", "LICENSE": b"License\n"}
        commit = "c" * 40
        sources = source_bindings(contents, {"id": "vue-language-server", "package_version": "0.1.0"},
                                  commit, "plugins/lsp/vue-language-server/bridge", "bridge")
        self.assertEqual(len(sources), len(contents))
        self.assertEqual(len({(source["name"], source["destination"]) for source in sources}), len(contents))
        for source in sources:
            file = source["files"][0]
            data = contents[file["path"]]
            self.assertEqual(source["url"], "https://raw.githubusercontent.com/merkr-software/CadencR/"
                             + commit + "/plugins/lsp/vue-language-server/bridge/" + file["path"])
            self.assertEqual(source["sha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(file["sha256"], source["sha256"])
            self.assertEqual(source["expanded_size"], len(data))
            self.assertEqual(source["destination"], "bridge")


if __name__ == "__main__":
    unittest.main()
