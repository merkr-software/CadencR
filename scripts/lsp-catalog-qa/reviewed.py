"""Compare a candidate handoff with the reviewed release policy, and export one tag's build store.

A match is evidence, never publication authority: the protected author workflow
checks the same digests again from its own trusted policy.
"""
import argparse
import os
from pathlib import Path
import sys

from handoff import MAX_FILE, ROOT, TARGETS, digest, payload_folder, regular, require, verify
from official_plugin_built import built_digests, open_store
from official_plugin_pack import parse_json
from official_plugin_tags import release_tag

ARCHIVE = "bundle.tar.gz"


def release_policy():
    return parse_json((ROOT / "plugins/release-policy.json").read_bytes())


def tagged(tag, policy):
    """The reviewed policy entry of an LSP release tag."""
    entry = policy["plugins"].get(release_tag(tag, policy)[0])
    require(isinstance(entry, dict) and entry["kind"] == "lsp" and built_digests(entry),
            "tag does not name a reviewed language server that CI builds")
    return entry


def archive_path(root, package, target):
    return root / package["id"] / "payload" / payload_folder(package["targets"][target], target) / ARCHIVE


def compare(root, package, policy):
    """One row per target: `(plugin, target, built digest, reviewed digest or None)`, then metadata drift."""
    plugin = "lsp-" + package["id"]
    entry = policy["plugins"].get(plugin)
    if entry is None:
        return [(plugin, target, package["targets"][target]["sha256"], None) for target in TARGETS], True
    rows = [(plugin, target, digest(regular(archive_path(root, package, target), MAX_FILE)),
             entry["payloads"][target]["files"][ARCHIVE]["sha256"]) for target in TARGETS]
    built = parse_json(regular(root / package["id"] / "package-template.json", 1024 * 1024))
    return rows, built != parse_json((ROOT / entry["package"]).read_bytes())


def export(root, package, entry, store):
    """Write `entry`'s archives as a store the release scripts accept: files named by SHA-256."""
    store.mkdir(parents=True, exist_ok=False)
    for target in TARGETS:
        data = regular(archive_path(root, package, target), MAX_FILE)
        (store / digest(data)).write_bytes(data)
    open_store(store, entry)


def report(rows, drifted):
    lines = ["### Built archives against the reviewed policy", "",
             "| Plugin | Target | Built SHA-256 | Reviewed |", "| --- | --- | --- | --- |"]
    lines += [f"| {plugin} | {target} | `{built}` | {'yes' if built == reviewed else '**no**'} |"
              for plugin, target, built, reviewed in rows]
    lines += ["", *(f"- `{plugin}`: the built `package-template.json` differs from the reviewed one." for plugin in drifted)]
    return "\n".join(lines) + "\n"


def run(args):
    require((args.tag is None) == (args.store is None), "a build store belongs to one release tag")
    policy = release_policy()
    entry = None if args.tag is None else tagged(args.tag, policy)
    _, packages = verify(args.handoff, args.manifest_sha256, args.source_commit)
    rows, drifted = [], []
    for package in packages:
        compared, drift = compare(args.handoff, package, policy)
        rows += compared
        drifted += ["lsp-" + package["id"]] if drift else []
    print(report(rows, drifted), end="")
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
            stream.write(report(rows, drifted))
    if drifted or any(built != reviewed for _, _, built, reviewed in rows):
        return False
    if entry is not None:
        require([package["id"] for package in packages] == [entry["id"]], "a tag builds only its own language server")
        export(args.handoff, packages[0], entry, args.store)
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--handoff", type=Path, required=True)
    parser.add_argument("--manifest-sha256", required=True)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--tag")
    parser.add_argument("--store", type=Path)
    sys.exit(0 if run(parser.parse_args()) else 1)
