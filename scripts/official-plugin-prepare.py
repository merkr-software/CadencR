"""Trusted orchestration only; Rust owns archive and registry business rules.

Never import, build, or execute candidate content. Prepared payloads must already
be reviewed files with an exact policy allowlist, including file modes: tracked
blobs, or files a separate CI build produced with the reviewed SHA-256.
"""
import contextlib
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

from official_plugin_built import is_built, open_store, read_built
from official_plugin_git import MAX_FILE, MAX_TREE, git, read_blobs, tracked_tree
from official_plugin_media import prepare_media
from official_plugin_pack import REPOSITORY, WEB_KINDS, body_key, digest, fail, json_bytes, pack, parse_json, relative
from official_plugin_tags import release_tag

# LSP archives may reach the core 64 MiB ceiling; one bounded 16 MiB lock accompanies them.
MAX_LSP_FILE = 64 * 1024 * 1024
MAX_LSP_TREE = 80 * 1024 * 1024
PREPARATION_ERRORS = (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError)


def source(repo, commit, path, expected_mode="100644"):
    relative(path)
    entry = git(repo, "ls-tree", commit, "--", path).decode().split()
    if not entry or entry[0] != expected_mode or entry[1] != "blob":
        fail("source must be regular tracked file with reviewed mode")
    size = git(repo, "cat-file", "-s", commit + ":" + path).decode().strip()
    if not size.isdecimal() or int(size) > MAX_FILE:
        fail("source file exceeds preparation limit")
    return git(repo, "show", commit + ":" + path)


def read_policy(repo, commit, tag, mode):
    policy = parse_json(source(repo, commit, "plugins/release-policy.json"))
    allowed = ("APPROVED",) if mode == "author-approved" else ("PENDING", "APPROVED")
    if policy.get("schema_version") != 2 or policy.get("publication") not in allowed:
        fail("unreviewed release policy")
    plugin, version = release_tag(tag, policy)
    entry = policy.get("plugins", {}).get(plugin)
    if not isinstance(entry, dict):
        fail("unknown or unapproved official plugin")
    if entry.get("version") != version:
        fail("source plugin version mismatch")
    kind = entry.get("kind")
    if kind not in ("theme", "provider", "tab", "page", "lsp") or plugin != kind + "-" + entry.get("id", ""):
        fail("invalid official plugin identity")
    relative(entry.get("source_path"))
    if not entry["source_path"].startswith("plugins/"):
        fail("invalid official plugin source root")
    if entry.get("preparation") != "READY":
        fail("official plugin source/package/target review is PENDING")
    if kind == "lsp":
        trusted = parse_json((pathlib.Path(os.environ["ROOT"]) / "plugins/release-policy.json").read_bytes())
        release_tag(tag, trusted)
        if trusted.get("plugins", {}).get(plugin) != entry:
            fail("LSP source policy differs from the trusted release policy")
    return policy, entry, plugin, version


def reviewed_files(specification):
    """The payload's file allowlist, with the source path each destination maps to."""
    files = specification["files"]
    if not isinstance(files, dict) or not files or len(files) > 4096:
        fail("invalid reviewed payload file allowlist")
    sources = {}
    for name, declaration in files.items():
        relative(name)
        if (not isinstance(declaration, dict)
                or set(declaration) - {"sha256", "mode", "source", "source_mode", "built"}
                or not {"sha256", "mode"} <= set(declaration)):
            fail("invalid reviewed payload file")
        sources[name] = relative(declaration.get("source", name))
    return files, sources


def check_closed_directories(specification, actual, tracked):
    # Closed runtime directories reject extra modules; unrelated author source is
    # deliberately not copied. Mapping blobs is not executing a build script.
    closed = specification.get("closed_directories", ["."])
    if not isinstance(closed, list) or not closed:
        fail("reviewed closed runtime directories required")
    for subtree in closed:
        prefix = "" if subtree == "." else relative(subtree) + "/"
        if ({name for name in actual if name.startswith(prefix)}
                != {name for name in tracked if name.startswith(prefix)}):
            fail("reviewed payload contains missing or extra source content")


def stage_payload(repo, commit, entry, target, specification, stage, store):
    if set(specification) - {"directory", "files", "closed_directories"} or not {"directory", "files"} <= set(specification):
        fail("invalid reviewed payload specification")
    directory = relative(specification["directory"])
    if directory != entry["source_path"] and not directory.startswith(entry["source_path"] + "/"):
        fail("payload directory escapes official source root")
    files, sources = reviewed_files(specification)
    built = {name for name in files if is_built(files[name])}
    actual = tracked_tree(repo, commit, directory)
    if any(sources[name] in actual for name in built):
        fail("a built payload file must not be tracked")
    check_closed_directories(specification, actual, {sources[name] for name in files if name not in built})
    stage.mkdir()
    objects = []
    for name, declaration in sorted(files.items()):
        file_mode = declaration["mode"]
        source_mode = declaration.get("source_mode", file_mode)
        if (file_mode not in ("100644", "100755") or source_mode not in ("100644", "100755")
                or (name not in built and actual.get(sources[name], ())[:2] != (source_mode, "blob"))):
            fail("unreviewed payload mode or non-regular file")
        if (entry["kind"] != "provider" and not (entry["kind"] == "tab" and target.startswith("backend-"))
                and file_mode != "100644"):
            fail("web/declarative payload must be non-executable")
        if not re.fullmatch("[0-9a-f]{64}", declaration["sha256"]):
            fail("payload digest review is PENDING")
        if name not in built:
            objects.append((name, actual[sources[name]][2]))

    def place(name, data):
        declaration = files[name]
        if digest(data) != declaration["sha256"]:
            fail("reviewed payload content mismatch")
        destination = stage / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        destination.chmod(0o755 if declaration["mode"] == "100755" else 0o644)

    max_file, remaining = (MAX_LSP_FILE, MAX_LSP_TREE) if entry["kind"] == "lsp" else (MAX_FILE, MAX_TREE)
    for name in sorted(built):
        data = read_built(store[files[name]["sha256"]], min(max_file, remaining))
        remaining -= len(data)
        place(name, data)
    with contextlib.closing(read_blobs(repo, objects, max_file=max_file, max_tree=remaining)) as blobs:
        for name, data in blobs:
            place(name, data)


def metadata(repo, commit, entry, version):
    path = relative(entry.get("package"))
    if not path.startswith(entry["source_path"] + "/"):
        fail("metadata escapes official source root")
    version_file = entry.get("version_file")
    if version_file is not None:
        relative(version_file)
        if not version_file.startswith(entry["source_path"] + "/"):
            fail("version manifest escapes official source root")
        if parse_json(source(repo, commit, version_file)).get("version") != version:
            fail("source plugin version mismatch")
    package = parse_json(source(repo, commit, path))
    host = package.get("package", {}).get("host", {})
    compatibility = host.get("compatibility", {})
    if (host.get("publisher") == "PENDING"
            or any(value == "PENDING" for value in compatibility.values())):
        fail("official plugin publisher/compatibility decisions are PENDING")
    kind = entry["kind"]
    if package.get("kind") != kind or not isinstance(package.get("package"), dict):
        fail("expected discriminated schema-2 package template")
    body = package["package"]
    identity = body.get(body_key(kind), {})
    if identity.get("id") != entry["id"] or identity.get("version") != version:
        fail("package template identity mismatch")
    if identity.get("repository") != "https://github.com/" + REPOSITORY:
        fail("package template source repository mismatch")
    return package, identity


def load_cli(mode, work, diagnostics):
    root = pathlib.Path(os.environ["ROOT"])
    home = work / "home"
    home.mkdir()
    tmp = work / "tmp"
    tmp.mkdir()
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(tmp)}
    pin = "scripts/cli-qualification.env" if mode == "qualification" else "tooling/marketplace-registry/ci/released-cli.env"
    cli = subprocess.check_output(["sh", str(root / "tooling/marketplace-registry/scripts/ci/fetch-released-cli.sh"),
                                   str(root / pin), str(work / "cli")], env=env, timeout=300).decode().strip()

    def run(*args):
        label = args[0] + " " + args[1]

        def retain(data):
            diagnostics.extend(label.encode() + b"\n" + data[:16384] + b"\n")
            del diagnostics[:-65536]

        try:
            completed = subprocess.run([cli, *args], env=env, timeout=60,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        except OSError as error:
            retain(str(error).encode())
            fail("official plugin " + label + " failed (CLI_START_FAILED)")
        except subprocess.TimeoutExpired as error:
            retain(error.stderr or b"")
            fail("official plugin " + label + " timed out")
        retain(completed.stderr)
        if completed.returncode != 0:
            match = re.search(rb"error\[([A-Z][A-Z0-9_]{0,79})\]", completed.stderr)
            code = match.group(1).decode() if match else "CLI_OPERATION_FAILED"
            fail("official plugin " + label + " failed (" + code + ")")
        return completed.stdout

    return run


def report_diagnostics(out, diagnostics):
    if not diagnostics:
        return
    log = None
    try:
        with tempfile.NamedTemporaryFile(prefix="official-plugin-diagnostics-", suffix=".log",
                                         dir=out.parent, delete=False) as log:
            log.write(diagnostics)
    except OSError:
        if log is None:
            print("Could not save private CLI diagnostics beside the requested output.", file=sys.stderr)
        else:
            print("Private CLI diagnostics may be incomplete: " + log.name, file=sys.stderr)
    else:
        print("Private CLI diagnostics: " + log.name, file=sys.stderr)


def write_release(out, work, release, metadata_file, media_assets=None):
    archives = release["archives"]
    out.mkdir(mode=0o700)
    try:
        for archive in archives:
            name = archive["name"]
            shutil.copyfile(work / name, out / name)
        for name, data in (media_assets or {}).items():
            (out / name).write_bytes(data)
        (out / "package.json").write_bytes(metadata_file)
        shutil.copyfile(work / "submission.json", out / "submission.json")
        assets = archives + release.get("media", [])
        (out / "SHA256SUMS").write_text("".join(a["sha256"] + "  " + a["name"] + "\n" for a in assets))
        (out / "release.json").write_bytes(json_bytes(release))
    except BaseException:
        shutil.rmtree(out)
        raise


def prepare(mode, repo, commit, tag, output, built_store=None):
    if mode not in ("production", "qualification", "author-approved"):
        fail("invalid preparation mode")
    if not re.fullmatch("[0-9a-f]{40}", commit):
        fail("full source commit required")
    origin = git(repo, "remote", "get-url", "origin").decode().strip()
    if origin not in ("https://github.com/" + REPOSITORY, "https://github.com/" + REPOSITORY + ".git",
                      "git@github.com:" + REPOSITORY + ".git"):
        fail("unexpected source repository")
    if mode == "author-approved":
        if (os.environ.get("GITHUB_REPOSITORY") != REPOSITORY
                or os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
                or os.environ.get("GITHUB_REF") != "refs/heads/main"):
            fail("author preparation requires trusted main dispatch")
    if mode == "production":
        if (os.environ.get("GITHUB_REPOSITORY") != REPOSITORY or os.environ.get("GITHUB_SHA") != commit
                or os.environ.get("GITHUB_REF") != "refs/tags/" + tag):
            fail("production requires matching authoritative GitHub tag context")
    policy, entry, plugin, version = read_policy(repo, commit, tag, mode)
    for ref in (commit, "refs/tags/" + tag):
        if git(repo, "rev-parse", "--verify", ref + "^{commit}").decode().strip() != commit:
            fail("tag source mismatch")
    out = pathlib.Path(output)
    if not out.is_absolute() or out.exists() or out.is_symlink() or out.parent.resolve() != out.parent:
        fail("output must be new absolute canonical path")
    package, _ = metadata(repo, commit, entry, version)
    diagnostics = bytearray()
    try:
        with tempfile.TemporaryDirectory(prefix="official-plugin-") as scratch:
            work = pathlib.Path(scratch)
            stages = {}
            payloads = entry.get("payloads")
            if not isinstance(payloads, dict) or not payloads:
                fail("reviewed payload targets are PENDING")
            store = open_store(built_store, entry)
            for index, (target, specification) in enumerate(sorted(payloads.items())):
                parent = work / ("payload-" + str(index))
                parent.mkdir()
                stage = parent / (entry["id"] if entry["kind"] in WEB_KINDS else "stage")
                stage_payload(repo, commit, entry, target, specification, stage, store)
                stages[target] = stage
            # Media is checked before the CLI runs; absent, every output is unchanged.
            media = prepare_media(repo, commit, entry, plugin, tag)
            run = load_cli(mode, work, diagnostics)
            archives = pack(run, work, entry, package, stages, tag, version)
            submission = {"schema_version": 2, "package": package,
                          "source": {"repository": "https://github.com/" + REPOSITORY, "commit": commit, "tag": tag},
                          "changelog": "Official plugin release " + tag}
            if media:
                submission["media"] = media.submission
            submission_file = work / "submission.json"
            submission_file.write_bytes(json_bytes(submission))
            # Existing Rust submission and publication validators are authoritative.
            run("registry", "plan-publication", "--submission", str(submission_file),
                "--repository", REPOSITORY, "--output", str(work / "plan.json"))
            metadata_file = json_bytes(package)
            release = {"schema_version": 2, "plugin": plugin, "version": version, "source_repository": REPOSITORY,
                       "source_commit": commit, "source_path": entry["source_path"], "tag": tag,
                       "archives": archives, "package": {"name": "package.json", "sha256": digest(metadata_file), "size": len(metadata_file)},
                       "publication": policy["publication"], "authority": mode}
            if media:
                release["media"] = media.records
            write_release(out, work, release, metadata_file, media and media.assets)
    except (SystemExit, *PREPARATION_ERRORS):
        report_diagnostics(out, diagnostics)
        raise


if __name__ == "__main__":
    try:
        prepare(*sys.argv[1:])
    except PREPARATION_ERRORS:
        fail("official plugin preparation failed; inspect reviewed inputs")
