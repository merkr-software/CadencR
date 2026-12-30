"""Package native CI payloads as inert data using the pinned Rust CLI.

No candidate Python/module/binary executes here. Only the trusted released CLI
owns archive and publication validation. The protected stage checks run identity.
"""
import argparse
import json
import pathlib
import re
import stat
import subprocess
import tempfile
from dataclasses import dataclass

from official_plugin_media import prepare_media
from official_plugin_pack import REPOSITORY, digest, json_bytes, parse_json

TARGETS = ("darwin-aarch64", "darwin-x86_64", "linux-aarch64", "linux-x86_64")
DOCUMENTS = ("LICENSE", "README.md", "icon.svg")
FILES = {*DOCUMENTS, "bin/provider", "qualification.json"}


@dataclass(frozen=True)
class ProviderRelease:
    id: str
    runtime: str
    real_runtime_key: str
    checks: tuple[str, ...]
    changelog: str

    def evidence(self, target, commit, version, executable_sha256):
        return {"schema_version": 1, "target": target, "source_commit": commit,
                "version": version, "executable_sha256": executable_sha256,
                "runtime": self.runtime, self.real_runtime_key: False,
                "checks": list(self.checks), "result": "PASS"}

    def tag(self, version):
        return f"plugins/provider-{self.id}/v{version}"


PROVIDERS = {
    "cursor": ProviderRelease(
        "cursor", "scripted-cursor-cli", "real_cursor_cli",
        ("version", "cold-models", "host-integration", "initialize", "session-new",
         "model-reconciliation", "scripted-prompt", "session-load", "access-restart", "stdin-close"),
        "Initial Cursor ACP connector for Cadencr v0.16.0, with native macOS and Linux payloads.",
    ),
    "antigravity": ProviderRelease(
        "antigravity", "scripted-antigravity-cli", "real_antigravity_cli",
        ("version", "host-integration", "scripted-connector-e2e"),
        "Initial Google Antigravity CLI connector for Cadencr, with native macOS and Linux payloads.",
    ),
}

RELEASE_NOTES = {
    ("cursor", "0.1.1"): (
        "Recognize CadencR-attached MCP tools when creating or restoring a Cursor session. "
        "CadencR v0.16.4 can approve eligible calls once in Auto Review. "
        "Cursor launcher ports stay out of the project's port list."
    ),
    ("cursor", "0.1.2"): (
        "Ship the official Cursor connector mark and artwork documentation, "
        "and refresh Rust dependencies to clear transitive advisories."
    ),
    ("cursor", "0.1.3"): (
        "Opt into host prewarming so new Cursor conversations open their ACP session ahead of the first prompt, "
        "reuse the native MCP inventory per workspace for 60 seconds when .cursor/mcp.json is unchanged, "
        "and skip redundant model and effort configuration calls when session/new already selects them."
    ),
    ("cursor", "0.1.4"): (
        "Keep Cursor idle on empty drafts in CadencR 0.17.2. Discover models when opening the picker or "
        "starting a session, and check for updates only on request. Show the actual MCP tool name and "
        "arguments when Cursor supplies them late, including calls approved in Full Access."
    ),
    ("cursor", "0.1.5"): (
        "Publish verified marketplace listing media (official Cursor icon and screenshots) "
        "for the marketplace-v2-media catalog channel."
    ),
    ("cursor", "0.1.6"): (
        "Replace the todo list cleanly when Cursor sends merge:false instead of mixing old and new items, "
        "rely on live ACP plan updates in CadencR 0.18.0, rebuild todo state on session/load, "
        "and refresh Rust dependencies to clear transitive advisories."
    ),
    ("cursor", "0.1.7"): (
        "Import the conversations saved by the Cursor CLI and continue them in CadencR 0.18.1 or later, "
        "without changing Cursor's files. Conversations of the Cursor editor are not covered. "
        "Keep the text and status of todo items when Cursor sends a partial update."
    ),
    ("cursor", "0.1.8"): (
        "Work with recent Cursor CLI versions, which refuse a session in a folder that is not trusted: "
        "the connector could not be installed, and conversations failed in Default and Auto Review. "
        "The folder of a conversation is now trusted when it starts, and Cursor remembers it."
    ),
    ("antigravity", "0.1.1"): (
        "Allow empty Antigravity plugins directories, disabled plugin entries, and local file:// folder project resources "
        "during MCP inventory verification so Auto-mode one-time approval for attached CadencR MCP tools succeeds cleanly. "
        "Replace serde_yaml_ng with serde-saphyr and pick up cli-discovery probe and process-session fixes."
    ),
    ("antigravity", "0.1.2"): (
        "Opt into host prewarming while deleting unused unprompted agy sessions on close, "
        "report the installed agy version and support updates from provider settings, "
        "fail pending host requests promptly when agy exits, "
        "and poll journals only while background work is pending."
    ),
    ("antigravity", "0.1.3"): (
        "Keep Antigravity idle on empty drafts in CadencR 0.17.2. Discover models when opening the picker "
        "or starting a session, and check for updates only on request. Show the underlying MCP tool and "
        "arguments in calls and approval requests when agy wraps them in call_mcp_tool."
    ),
    ("antigravity", "0.1.4"): (
        "Publish verified marketplace listing media (official Google Antigravity icon and screenshots) "
        "for the marketplace-v2-media catalog channel."
    ),
    ("antigravity", "0.1.5"): (
        "Report failed agy turns as real JSON-RPC errors instead of normal replies, "
        "map agy 1.5.16+ update_steps calls to the CadencR todo list (excluding subagents), "
        "report account plan limits via agy usage --json on agy 1.5.22+ for CadencR 0.18.0, "
        "and refresh Rust dependencies to clear transitive advisories."
    ),
    ("antigravity", "0.1.6"): (
        "Add an Access control (Default, Auto Review, Full Access) that applies without restarting agy, "
        "with guardrails that refuse privilege escalation and destructive system commands, "
        "and ask before what they cannot judge. "
        "Let Git work inside linked worktrees without extra approvals. "
        "Import the conversations saved by agy and continue them in CadencR 0.18.1 or later."
    ),
}

# Reviewed listing media per provider, in the `release-policy.json` `media` shape.
MEDIA = {
    "cursor": {
        "manifest": "plugins/media/provider-cursor/media.json",
        "files": {
            "gallery-1.webp": {
                "sha256": "886feff36a46ea5ea25540abfd1100d2dd217f8b3313717020839771ccc4688f",
                "mode": "100644",
            },
            "gallery-2.webp": {
                "sha256": "592200d674ee756aedee3180f098f51ec8bdca0e665bd54a9a814ec35747262a",
                "mode": "100644",
            },
            "gallery-3.webp": {
                "sha256": "c3486f62f0a622c84e27461ea2cd2c6984c61bbed9291e0829fefc3d43b634ab",
                "mode": "100644",
            },
            "icon.png": {
                "sha256": "587bf6065a1d0b3ae91457d90655cb34e832b1ba793caebd1b012723a2c500b9",
                "mode": "100644",
            },
            "media.json": {
                "sha256": "22dc6f20272c04c551e4c14d58aaa0143817a941e747a52ec44e4a5bd3dbb387",
                "mode": "100644",
            },
        },
    },
    "antigravity": {
        "manifest": "plugins/media/provider-antigravity/media.json",
        "files": {
            "gallery-1.webp": {
                "sha256": "f6f0c910cb00a7f23380050577d19fe2590ad496abc57f3f544ba9fac2ed63b2",
                "mode": "100644",
            },
            "gallery-2.webp": {
                "sha256": "7e27cf4a82d586de09e88cbfe9b757ef8133d442ce1c14e98941261a2024e5c6",
                "mode": "100644",
            },
            "gallery-3.webp": {
                "sha256": "f09670e1ff7b8d8ee0a5579d88160e5a0245748bde98f443647b8678bd3d22a6",
                "mode": "100644",
            },
            "icon.png": {
                "sha256": "2ad2587795489383794e7d1b2a3014b994a9432c996302668065e2b58394cdb5",
                "mode": "100644",
            },
            "media.json": {
                "sha256": "bf716c9e94a5ab7ab8540674cf6de009c82ff3685e905cf3a298beec099a8f04",
                "mode": "100644",
            },
        },
    },
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(path, limit):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= limit, "non-regular or oversized payload")
    with path.open("rb") as source:
        data = source.read(limit + 1)
    require(len(data) <= limit, "payload exceeds byte limit")
    return data


def tracked(repo, commit, provider, name):
    return subprocess.check_output(["git", "-C", str(repo), "show", f"{commit}:plugins/providers/{provider.id}/{name}"],
                                   timeout=30)


def version_at(repo, commit, provider):
    version = parse_json(tracked(repo, commit, provider, "package.json"))["version"]
    require(isinstance(version, str) and
            re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version),
            "stable version required")
    return version


def payload(directory, target, commit, version, documents, provider):
    require(not directory.is_symlink() and directory.is_dir(), "missing native payload")
    paths = list(directory.rglob("*"))
    require(all(not path.is_symlink() for path in paths), "symlink in native payload")
    require({str(path.relative_to(directory)) for path in paths if not path.is_dir()} == FILES,
            "native payload contains missing or extra files")
    require({str(path.relative_to(directory)) for path in paths if path.is_dir()} == {"bin"},
            "native payload contains extra directories")
    executable = read(directory / "bin/provider", 32 * 1024 * 1024)
    evidence = parse_json(read(directory / "qualification.json", 64 * 1024))
    expected = provider.evidence(target, commit, version, digest(executable))
    require(json_bytes(evidence) == json_bytes(expected),
            "native qualification does not bind the payload/source/target")
    for name, source in documents.items():
        require(read(directory / name, 256 * 1024) == source, "distribution document mismatch")
    return evidence, executable


def listing_media(args, provider, tag):
    """The provider's reviewed listing media at the source commit, or None."""
    if provider.id not in MEDIA:
        return None
    entry = {"kind": "provider", "id": provider.id, "media": MEDIA[provider.id]}
    return prepare_media(args.source_repo, args.source_commit, entry, f"provider-{provider.id}", tag)


def prepare(args):
    require(re.fullmatch("[0-9a-f]{40}", args.source_commit), "full source SHA required")
    require(not args.output.exists() and not args.output.is_symlink(), "output must be new")
    provider = PROVIDERS[args.provider]
    metadata = parse_json(tracked(args.source_repo, args.source_commit, provider, "package-template.json"))
    identity = metadata["package"]["agent"]
    version = version_at(args.source_repo, args.source_commit, provider)
    require(identity["id"] == provider.id and identity["version"] == version, "provider version or identity mismatch")
    targets = identity["distribution"]["binary"]
    require(set(targets) == set(TARGETS), "unexpected native provider target set")
    documents = {name: tracked(args.source_repo, args.source_commit, provider, name) for name in DOCUMENTS}
    tag = provider.tag(version)
    # Checked before any output or CLI run; without media every output is unchanged.
    media = listing_media(args, provider, tag)
    scratch = pathlib.Path(tempfile.mkdtemp(prefix=f"{provider.id}-package-"))
    print(f"Private packaging scratch retained: {scratch}")
    args.output.mkdir(mode=0o700)
    archives, evidence = [], []
    names = {target: f"provider-{provider.id}-{version}-{target}.tar.gz" for target in TARGETS}
    for target, name in names.items():
        targets[target].update(archive=f"https://github.com/{REPOSITORY}/releases/download/{tag.replace('/', '%2F')}/{name}",
                               sha256="0" * 64)
    package_file = scratch / "package.json"
    package_file.write_bytes(json_bytes(metadata["package"]))
    for target, name in names.items():
        directory = args.input / f"{provider.id}-native-{target}-{args.source_commit}"
        qualified, executable = payload(directory, target, args.source_commit, version, documents, provider)
        evidence.append(qualified)
        # Package the same executable bytes that were checked against the evidence.
        stage = scratch / target
        (stage / "bin").mkdir(parents=True)
        for path, data in (documents | {"bin/provider": executable}).items():
            destination = stage / path
            destination.write_bytes(data)
            destination.chmod(0o755 if path == "bin/provider" else 0o644)
        archive = args.output / name
        result = subprocess.check_output([str(args.cli), "registry", "pack-provider", "--package", str(package_file),
                                          "--target", target, "--directory", str(stage), "--output", str(archive)], timeout=60)
        data = read(archive, 64 * 1024 * 1024)
        asset = {"name": name, "sha256": digest(data), "size": len(data)}
        receipt = {"target": target, "archive": str(archive), "sha256": asset["sha256"], "size": asset["size"]}
        require(parse_json(result) == receipt, "packaging receipt mismatch")
        targets[target]["sha256"] = asset["sha256"]
        archives.append(asset)
    media_assets = []
    for record in media.records if media else ():
        (args.output / record["name"]).write_bytes(media.assets[record["name"]])
        media_assets.append({key: record[key] for key in ("name", "sha256", "size")})
    package = json_bytes(metadata)
    (args.output / "package.json").write_bytes(package)
    submission = {"schema_version": 2, "package": metadata, "source": {
        "repository": f"https://github.com/{REPOSITORY}", "commit": args.source_commit, "tag": tag},
        "changelog": RELEASE_NOTES.get((provider.id, version), provider.changelog)}
    if media:
        submission["media"] = media.submission
    (args.output / "submission.json").write_bytes(json_bytes(submission))
    (args.output / "qualification.json").write_bytes(json_bytes(evidence))
    for command, path in (("validate-metadata", "package.json"), ("validate-submission", "submission.json")):
        subprocess.run([str(args.cli), "registry", command, str(args.output / path)], check=True, timeout=60)
    policy = parse_json((pathlib.Path(__file__).parent / "official-plugin-author-policy.json").read_bytes())
    request = {"schema_version": 1, "repository": REPOSITORY, "expected_repository_id": policy["repository_id"],
               "expected_account": policy["author_account"], "tag": tag, "source_commit": args.source_commit,
               "release_notes": submission["changelog"], "prerelease": False, "archive": archives[0],
               "additional_archives": archives[1:] + media_assets, "metadata": {"name": "package.json", "size": len(package), "sha256": digest(package)}}
    data = (json.dumps(request, sort_keys=True, separators=(",", ":")) + "\n").encode()
    (args.output / "request.json").write_bytes(data)
    return digest(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--provider", choices=PROVIDERS, required=True)
    parser.add_argument("--input", required=True, type=pathlib.Path)
    parser.add_argument("--output", required=True, type=pathlib.Path)
    parser.add_argument("--source-repo", required=True, type=pathlib.Path)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--cli", required=True, type=pathlib.Path)
    print(prepare(parser.parse_args()))
