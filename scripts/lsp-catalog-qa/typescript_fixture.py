"""Test double: the reviewed TypeScript package around two tiny inert npm tarballs."""
import gzip
import json
from pathlib import Path
import tarfile

import handoff

IDENTIFIER = "typescript-language-server"
TAG = "lsp-typescript-language-server-v0.1.1"
PACKAGE = "plugins/lsp/" + IDENTIFIER
ENTRY = "lib/cli.mjs"
TREES = {
    IDENTIFIER: {ENTRY: b"throw new Error('inert test fixture must never execute')"},
    "typescript": {"lib/tsc.js": b"inert"},
}


def canonical_archive(contents):
    """The deterministic archive the CLI would pack: ustar members in path order, closed by two empty blocks."""
    pieces = []
    for name in sorted(contents, key=lambda path: path.split("/")):
        member = tarfile.TarInfo(name)
        member.size, member.mode = len(contents[name]), 0o644
        pieces += [member.tobuf(tarfile.USTAR_FORMAT), contents[name], bytes(-len(contents[name]) % 512)]
    return gzip.compress(b"".join(pieces) + bytes(1024), mtime=0)


def tarball(contents):
    """The same files as npm serves them, under one top folder."""
    return canonical_archive({"package/" + name: data for name, data in contents.items()})


def build():
    """The npm tarballs by URL, the canonical archive, and the lock, template and policy that review them."""
    reviewed = handoff.ROOT / PACKAGE
    lock = json.loads((reviewed / "payload/source-lock.json").read_bytes())
    template = json.loads((reviewed / "package-template.json").read_bytes())
    policy = json.loads((handoff.ROOT / "plugins/release-policy.json").read_bytes())
    tarballs, tree = {}, {}
    for source in lock["sources"]:
        contents = {**TREES[source["name"]], "package.json": json.dumps(
            {"name": source["name"], "version": source["version"]}).encode()}
        tarballs[source["url"]] = data = tarball(contents)
        source.update(sha256=handoff.digest(data), expanded_size=sum(map(len, contents.values())), files=[
            {"path": name, "sha256": handoff.digest(value), "size": len(value), "mode": "100644"}
            for name, value in sorted(contents.items())])
        prefix = "" if source["destination"] == "." else source["destination"] + "/"
        tree.update({prefix + name: value for name, value in contents.items()})
    archive = canonical_archive(tree)
    for target in template["package"]["lsp"]["distribution"]["binary"].values():
        target.update(sha256=handoff.digest(archive), size=len(archive),
                      entry_sha256=handoff.digest(tree[ENTRY]), entry_size=len(tree[ENTRY]))
    lock_bytes = json.dumps(lock).encode()
    entry = policy["plugins"]["lsp-" + IDENTIFIER]
    for payload in entry["payloads"].values():
        payload["files"]["bundle.tar.gz"]["sha256"] = handoff.digest(archive)
        payload["files"]["source-lock.json"]["sha256"] = handoff.digest(lock_bytes)
    policy["plugins"] = {"lsp-" + IDENTIFIER: entry}
    return tarballs, archive, lock_bytes, template, policy


TARBALLS, ARCHIVE, LOCK, TEMPLATE, POLICY = build()
SHA256 = handoff.digest(ARCHIVE)


def checkout(root):
    """Write the synthetic reviewed sources; like the repository, they hold no archive."""
    payload = root / PACKAGE / "payload"
    payload.mkdir(parents=True)
    (payload / "source-lock.json").write_bytes(LOCK)
    (root / PACKAGE / "package-template.json").write_text(json.dumps(TEMPLATE))
    (root / "plugins/release-policy.json").write_text(json.dumps(POLICY))
    return root


def fake_cli(calls):
    """Stands in for `prepare.invoke`: packs the canonical archive and accepts every validation."""
    def invoke(arguments, directory):
        calls.append(arguments)
        if arguments[1:3] == ["plugin", "validate"]:
            return {}
        target = arguments[arguments.index("--target") + 1]
        destination = Path(arguments[-1])
        destination.write_bytes(ARCHIVE)
        receipt = {key: value for key, value in TEMPLATE["package"]["lsp"]["distribution"]["binary"][target].items()
                   if key != "node_min_version"}
        return {**receipt, "kind": "lsp", "target": target, "archive": str(destination)}
    return invoke
