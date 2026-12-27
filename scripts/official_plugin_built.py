"""Reviewed payload files that a CI build supplies instead of Git tracking them.

`plugins/release-policy.json` marks such a file `"built": true` and still reviews
its SHA-256 and mode, so a build brings bytes and never authority. A store is a
flat directory of files, each named by its own SHA-256; it holds exactly the
reviewed digests of one plugin. Nothing here executes what a store contains.
"""
import os
import pathlib
import re
import stat
import subprocess

from official_plugin_pack import REPOSITORY, fail

# The unprivileged workflow that builds each plugin kind at a release commit.
BUILD_WORKFLOWS = {"lsp": ".github/workflows/lsp-catalog-qualification.yml",
                   "page": ".github/workflows/official-plugin-release.yml"}
MAX_STORE = 256 * 1024 * 1024


def is_built(declaration):
    if "built" not in declaration:
        return False
    if declaration["built"] is not True:
        fail("invalid reviewed built payload file")
    return True


def built_digests(entry):
    """The SHA-256 of every file of `entry` that a build supplies. Payload staging reports other shapes."""
    payloads = entry.get("payloads")
    specifications = payloads.values() if isinstance(payloads, dict) else ()
    allowlists = [item.get("files") for item in specifications if isinstance(item, dict)]
    return {declaration.get("sha256") for files in allowlists if isinstance(files, dict)
            for declaration in files.values() if isinstance(declaration, dict) and is_built(declaration)}


def open_store(store, entry):
    """`sha256 -> file` for the built files of `entry`, which the store must hold exactly."""
    expected = built_digests(entry)
    if store is None:
        if expected:
            fail("reviewed payload needs the files its CI build produced")
        return {}
    paths = {path.name: path for path in pathlib.Path(store).iterdir()}
    if not expected or set(paths) != expected:
        fail("built payload store differs from the reviewed digests")
    if any(not stat.S_ISREG(path.lstat().st_mode) for path in paths.values()):
        fail("built payload store must contain only regular files")
    return paths


def read_built(path, limit):
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        fail("source payload exceeds preparation limit")
    return data


def store_artifact(commit):
    return f"official-plugin-built-{commit}"


def build_artifacts(api, run_id, commit, workflow, repository_id, maximum):
    """The artifacts of the successful run of `workflow` for exactly `commit`."""
    if not re.fullmatch("[1-9][0-9]{0,19}", run_id):
        raise ValueError("invalid build run")
    run = api(f"/actions/runs/{run_id}")
    if (run.get("head_sha") != commit or run.get("status") != "completed"
            or run.get("conclusion") != "success" or run.get("path") != workflow
            or run.get("event") not in ("push", "workflow_dispatch")
            or run.get("repository", {}).get("id") != repository_id
            or run.get("head_repository", {}).get("id") != repository_id):
        raise ValueError("build provenance mismatch")
    listing = api(f"/actions/runs/{run_id}/artifacts?per_page=100")
    artifacts = listing.get("artifacts", [])
    if listing.get("total_count") != len(artifacts) or len(artifacts) > maximum:
        raise ValueError("ambiguous artifact listing")
    return artifacts


def require_artifacts(artifacts, names, maximum_size):
    """Refuse anything but one downloadable artifact of each expected name."""
    if (sorted(artifact["name"] for artifact in artifacts) != sorted(names)
            or any(artifact.get("expired") is not False or not 0 < artifact.get("size_in_bytes", 0) <= maximum_size
                   for artifact in artifacts)):
        raise ValueError("build artifacts missing, expired, oversized or ambiguous")


def fetch_store(api, token, run_id, entry, commit, repository_id, destination):
    """Download the store a build run retained for `commit`, as inert data."""
    workflow = BUILD_WORKFLOWS.get(entry["kind"])
    if workflow is None:
        raise ValueError("no reviewed build workflow for this plugin kind")
    name = store_artifact(commit)
    artifacts = [artifact for artifact in build_artifacts(api, run_id, commit, workflow, repository_id, 100)
                 if artifact.get("name") == name]
    require_artifacts(artifacts, [name], MAX_STORE)
    subprocess.run(["gh", "run", "download", run_id, "--repo", REPOSITORY, "--name", name, "--dir", str(destination)],
                   env=dict(os.environ, GH_TOKEN=token), check=True, timeout=480,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
