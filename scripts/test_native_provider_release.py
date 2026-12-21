"""Publication-boundary tests: native bytes are data, never executable input."""
import argparse
import copy
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import native_provider_release_prepare as prepare
from test_official_plugin_media import extended, jpeg, png

SPEC = importlib.util.spec_from_file_location(
    "native_provider_stage", pathlib.Path(__file__).with_name("native-provider-release-stage.py"))
stage = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(stage)
SOURCE = "a" * 40
ROOT = pathlib.Path(__file__).resolve().parent.parent
# Real Git for fixture repositories: tests patch subprocess.run to observe CLI validation.
RUN = subprocess.run


def git(repo, *args, **kwargs):
    return RUN(["git", "-C", str(repo), *args], stdout=subprocess.PIPE, check=True, timeout=30, **kwargs).stdout


class PayloadTests:
    def setUp(self):
        self.root = pathlib.Path(tempfile.mkdtemp(prefix="native-provider-release-test-"))
        (self.root / "bin").mkdir()
        (self.root / "bin/provider").write_bytes(b"inert native artifact")
        for name in ("LICENSE", "README.md", "icon.svg"):
            (self.root / name).write_bytes(name.encode())
        self.evidence = self.provider.evidence("darwin-aarch64", SOURCE, "0.1.0",
                                               prepare.digest(b"inert native artifact"))
        self.save()

    def save(self):
        (self.root / "qualification.json").write_text(json.dumps(self.evidence))

    def validate(self):
        documents = {name: name.encode() for name in prepare.DOCUMENTS}
        return prepare.payload(self.root, "darwin-aarch64", SOURCE, "0.1.0", documents, self.provider)

    def test_accepts_exact_native_source_binding(self):
        mode = (self.root / "bin/provider").stat().st_mode
        self.assertEqual(self.validate(), (self.evidence, b"inert native artifact"))
        self.assertEqual((self.root / "bin/provider").stat().st_mode, mode)

    def test_rejects_changed_binary_source_target_version_or_evidence(self):
        for key, value in (("target", "linux-x86_64"), ("source_commit", "b" * 40),
                           ("version", "9.9.9"), ("executable_sha256", "0" * 64),
                           ("checks", []), (self.provider.real_runtime_key, True), ("result", "FAIL"),
                           ("schema_version", True), (self.provider.real_runtime_key, 0)):
            with self.subTest(key=key):
                original = self.evidence[key]
                self.evidence[key] = value
                self.save()
                with self.assertRaises(ValueError):
                    self.validate()
                self.evidence[key] = original
        self.save()
        (self.root / "bin/provider").write_bytes(b"different bytes")
        with self.assertRaises(ValueError):
            self.validate()

    def test_rejects_extra_files_and_directories(self):
        (self.root / "extra").mkdir()
        with self.assertRaises(ValueError):
            self.validate()

    def test_rejects_symlink_instead_of_binary(self):
        other = self.root / "other"
        other.write_bytes(b"inert native artifact")
        (self.root / "bin/provider").unlink()
        (self.root / "bin/provider").symlink_to(other)
        with self.assertRaises(ValueError):
            self.validate()

    def test_rejects_changed_source_document(self):
        (self.root / "README.md").write_text("changed")
        with self.assertRaises(ValueError):
            self.validate()

    def test_rejects_duplicate_qualification_keys(self):
        (self.root / "qualification.json").write_text('{"schema_version":2,' + json.dumps(self.evidence)[1:])
        with self.assertRaises(ValueError):
            self.validate()

    def test_bounded_regular_read(self):
        with self.assertRaises(ValueError):
            prepare.read(self.root / "bin/provider", 1)


class ProvenanceTests:
    def setUp(self):
        self.args = argparse.Namespace(build_run="123", source_commit=SOURCE, provider=self.provider.id)
        self.policy = {"repository_id": 10}
        self.run = {"head_sha": SOURCE, "status": "completed", "conclusion": "success",
                    "path": ".github/workflows/cursor-provider-build.yml", "event": "push",
                    "repository": {"id": 10}, "head_repository": {"id": 10}}
        self.artifacts = [{"name": f"{self.provider.id}-native-{target}-{SOURCE}", "expired": False, "size_in_bytes": 100}
                          for target in prepare.TARGETS]

    def download(self):
        listing = {"total_count": len(self.artifacts), "artifacts": self.artifacts}
        with patch.object(stage, "api", side_effect=[self.run, listing]), \
                patch.object(stage.subprocess, "run") as run:
            stage.download(self.args, self.policy, pathlib.Path("/inert-payloads"))
            return run

    def test_accepts_exact_run_and_downloads_only_four_named_artifacts(self):
        run = self.download()
        run.assert_called_once()
        command = run.call_args.args[0]
        self.assertEqual(command[:4], ["gh", "run", "download", self.args.build_run])
        self.assertEqual(command[command.index("--dir") + 1], "/inert-payloads")
        self.assertEqual([command[index + 1] for index, arg in enumerate(command) if arg == "--name"],
                         [artifact["name"] for artifact in self.artifacts])

    def test_rejects_foreign_sha_workflow_repository_event_or_failed_build(self):
        for key, value in (("head_sha", "b" * 40), ("path", ".github/workflows/other.yml"),
                           ("repository", {"id": 99}), ("head_repository", {"id": 99}),
                           ("event", "pull_request"), ("conclusion", "failure"), ("status", "in_progress")):
            with self.subTest(key=key):
                original = copy.deepcopy(self.run)
                self.run[key] = value
                with self.assertRaises(ValueError):
                    self.download()
                self.run = original

    def test_rejects_missing_duplicate_expired_and_oversized_artifacts(self):
        original = copy.deepcopy(self.artifacts)
        other_provider = next(provider for provider in prepare.PROVIDERS if provider != self.provider.id)
        for artifacts in (original[:-1], original + [original[0]],
                          [{**artifact, "name": artifact["name"].replace(self.provider.id, other_provider, 1)}
                           for artifact in original],
                          [{**original[0], "expired": True}, *original[1:]],
                          [{**original[0], "size_in_bytes": 41 * 1024 * 1024}, *original[1:]]):
            self.artifacts = artifacts
            with self.assertRaises(ValueError):
                self.download()

    def test_rejects_untrusted_context_before_any_network_or_process(self):
        with patch.dict(stage.os.environ, {}, clear=True), patch.object(stage, "api") as api, \
                patch.object(stage.subprocess, "run") as run:
            with self.assertRaises(ValueError):
                stage.validate_context(self.args)
            api.assert_not_called()
            run.assert_not_called()


class RequestTests:
    source = SOURCE

    def setUp(self):
        self.root = pathlib.Path(tempfile.mkdtemp(prefix="native-provider-request-test-"))
        self.sources()
        self.template = (pathlib.Path(__file__).parent.parent /
                         f"plugins/providers/{self.provider.id}/package-template.json").read_bytes()
        self.version = json.loads(self.template)["package"]["agent"]["version"]
        self.inputs = self.root / "inputs"
        self.inputs.mkdir()
        for target in prepare.TARGETS:
            directory = self.inputs / f"{self.provider.id}-native-{target}-{self.source}"
            (directory / "bin").mkdir(parents=True)
            binary = b"inert test payload " + target.encode()
            (directory / "bin/provider").write_bytes(binary)
            for name in ("LICENSE", "README.md", "icon.svg"):
                (directory / name).write_bytes(name.encode())
            evidence = self.provider.evidence(target, self.source, self.version, prepare.digest(binary))
            (directory / "qualification.json").write_text(json.dumps(evidence))

    def sources(self):
        """No Git objects: without media nothing beyond the patched documents is read."""

    def tracked(self, repo, commit, provider, name):
        self.assertEqual(provider.id, self.provider.id)
        if name == "package-template.json":
            return self.template
        if name == "package.json":
            return json.dumps({"version": self.version}).encode()
        return name.encode()

    def pack(self, args, **kwargs):
        if args[0] == "git":
            return git(*args[2:], stderr=kwargs.get("stderr"))
        self.assertEqual(args[:2], ["/trusted/cli", "registry"])
        self.assertEqual(args[2], "pack-provider")
        target = args[args.index("--target") + 1]
        staging = pathlib.Path(args[args.index("--directory") + 1])
        executable = staging / "bin/provider"
        self.assertEqual(executable.read_bytes(), b"inert test payload " + target.encode())
        self.assertEqual(executable.stat().st_mode & 0o777, 0o755)
        archive = pathlib.Path(args[args.index("--output") + 1])
        data = b"canonical packer fixture " + target.encode()
        archive.write_bytes(data)
        return json.dumps({"target": target, "archive": str(archive),
                           "sha256": prepare.digest(data), "size": len(data)}).encode()

    def build(self, name):
        args = argparse.Namespace(provider=self.provider.id, input=self.inputs,
                                  output=self.root / name, source_repo=self.root,
                                  source_commit=self.source, cli=pathlib.Path("/trusted/cli"))
        with patch.object(prepare, "tracked", side_effect=self.tracked), \
                patch.object(prepare.subprocess, "check_output", side_effect=self.pack), \
                patch.object(prepare.subprocess, "run") as validate:
            digest = prepare.prepare(args)
            self.assertEqual(validate.call_count, 2)
            self.assertEqual(validate.call_args.args[0][2:], ["validate-submission", str(args.output / "submission.json")])
        return digest, args.output

    def test_inspect_and_publish_reconstruction_have_identical_request_bytes(self):
        with patch.dict(prepare.MEDIA, {}, clear=True):
            first, one = self.build("inspection")
            second, two = self.build("publication")
        self.assertEqual(first, second)
        self.assertEqual((one / "request.json").read_bytes(), (two / "request.json").read_bytes())
        request = json.loads((one / "request.json").read_bytes())
        self.assertEqual(request["source_commit"], self.source)
        self.assertNotIn("media", json.loads((one / "submission.json").read_bytes()))
        self.assertFalse(any(path.name.startswith("media-") for path in one.iterdir()))
        self.assertEqual(request["tag"], f"plugins/provider-{self.provider.id}/v{self.version}")
        self.assertEqual(len(request["additional_archives"]), 3)
        for item in [request["metadata"], request["archive"], *request["additional_archives"]]:
            self.assertEqual(prepare.digest((one / item["name"]).read_bytes()), item["sha256"])

    def test_changed_artifact_is_refused_before_request_creation(self):
        target = prepare.TARGETS[0]
        (self.inputs / f"{self.provider.id}-native-{target}-{self.source}" / "bin/provider").write_bytes(b"changed")
        with patch.dict(prepare.MEDIA, {}, clear=True), self.assertRaises(ValueError):
            self.build("refused")
        self.assertFalse((self.root / "refused/request.json").exists())


class MediaRequestTests(RequestTests):
    """Listing media read from a real Git commit, as the trusted checkout provides it."""
    images = {"icon.png": png(256, 256), "gallery-1.webp": extended(1600, 1000), "gallery-2.jpg": jpeg(1280, 800)}

    def sources(self):
        directory = self.root / f"plugins/media/provider-{self.provider.id}"
        directory.mkdir(parents=True)
        manifest = {"schema_version": 1, "target": {"kind": "provider", "id": self.provider.id},
                    "icon": {"path": "icon.png"},
                    "gallery": [{"path": "gallery-1.webp", "caption": "Agent picker"}, {"path": "gallery-2.jpg"}]}
        files = dict(self.images, **{"media.json": json.dumps(manifest).encode()})
        for name, data in files.items():
            (directory / name).write_bytes(data)
        self.declaration = {"manifest": f"plugins/media/provider-{self.provider.id}/media.json",
                            "files": {name: {"sha256": prepare.digest(data), "mode": "100644"}
                                      for name, data in files.items()}}
        self.source = self.commit()

    def commit(self):
        env = {"PATH": os.environ["PATH"], "HOME": str(self.root), "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_CONFIG_GLOBAL": os.devnull, "GIT_AUTHOR_NAME": "Synthetic fixture",
               "GIT_AUTHOR_EMAIL": "fixture@example.invalid", "GIT_COMMITTER_NAME": "Synthetic fixture",
               "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}
        for args in (["init", "-q"], ["add", "-A", "plugins"],
                     ["-c", "commit.gpgsign=false", "commit", "-qm", "synthetic media"]):
            git(self.root, *args, env=env)
        return git(self.root, "rev-parse", "HEAD").decode().strip()

    def test_declared_media_only_add_assets_submission_media_and_request_entries(self):
        with patch.dict(prepare.MEDIA, {}, clear=True):
            _, plain = self.build("plain")
        with patch.dict(prepare.MEDIA, {self.provider.id: self.declaration}, clear=True):
            first, one = self.build("media")
            second, two = self.build("repeat")
        self.assertEqual(first, second)
        names = ["media-icon.png", "media-gallery-1.webp", "media-gallery-2.jpg"]
        self.assertEqual(sorted(path.name for path in one.iterdir()),
                         sorted([path.name for path in plain.iterdir()] + names))
        for path in plain.iterdir():
            if path.name not in ("submission.json", "request.json"):
                self.assertEqual(path.read_bytes(), (one / path.name).read_bytes(), path.name)
        for path in one.iterdir():
            self.assertEqual(path.read_bytes(), (two / path.name).read_bytes(), path.name)
        for name, data in zip(names, self.images.values()):
            self.assertEqual((one / name).read_bytes(), data)
        submission = json.loads((one / "submission.json").read_bytes())
        release = f"https://github.com/{prepare.REPOSITORY}/releases/download/plugins%2Fprovider-{self.provider.id}%2Fv{self.version}/"
        self.assertEqual(submission["media"]["icon"], {"url": release + names[0], "sha256": prepare.digest(self.images["icon.png"]),
                                                       "size": len(self.images["icon.png"]), "media_type": "image/png",
                                                       "width": 256, "height": 256})
        self.assertEqual([(image["url"], image.get("caption")) for image in submission["media"]["gallery"]],
                         [(release + names[1], "Agent picker"), (release + names[2], None)])
        del submission["media"]
        self.assertEqual(submission, json.loads((plain / "submission.json").read_bytes()))
        request = json.loads((one / "request.json").read_bytes())
        baseline = json.loads((plain / "request.json").read_bytes())
        self.assertEqual(request["additional_archives"][:3], baseline["additional_archives"])
        self.assertEqual(request["additional_archives"][3:], [
            {"name": name, "sha256": prepare.digest(data), "size": len(data)}
            for name, data in zip(names, self.images.values())])
        self.assertEqual(dict(request, additional_archives=baseline["additional_archives"]), baseline)

    def test_unreviewed_media_fail_before_output_or_packaging(self):
        changed = copy.deepcopy(self.declaration)
        changed["files"]["icon.png"]["sha256"] = "0" * 64
        link = self.root / f"plugins/media/provider-{self.provider.id}/gallery-2.jpg"
        for name, declaration, reason in (("digest", changed, "content mismatch"),
                                          ("symlink", self.declaration, "non-regular file")):
            if name == "symlink":
                link.unlink()
                link.symlink_to("icon.png")
                self.source = self.commit()
            with self.subTest(name=name), patch.dict(prepare.MEDIA, {self.provider.id: declaration}), \
                    patch.object(prepare.tempfile, "mkdtemp", side_effect=AssertionError("packaging began")), \
                    self.assertRaisesRegex(SystemExit, reason):
                self.build(name)
            self.assertFalse((self.root / name).exists())


class ListingMediaActivationTests(unittest.TestCase):
    """Native providers validate with the author CLI; registries consume with theirs."""
    last_pre_media_cli = (0, 15, 9)

    def test_declarations_need_media_capable_pinned_clis_and_reviewed_digests(self):
        if prepare.MEDIA:
            for pin in ("scripts/official-plugin-author-cli.env", "tooling/marketplace-registry/ci/released-cli.env"):
                version = re.search(r"^CADENCR_RELEASE_VERSION=(\d+)\.(\d+)\.(\d+)", (ROOT / pin).read_text(), re.M)
                self.assertGreater(tuple(map(int, version.groups())), self.last_pre_media_cli, f"{pin} predates listing media")
        for provider, declaration in prepare.MEDIA.items():
            self.assertIn(provider, prepare.PROVIDERS)
            directory = (ROOT / declaration["manifest"]).parent
            for name, reviewed in declaration["files"].items():
                self.assertEqual(prepare.digest((directory / name).read_bytes()), reviewed["sha256"], name)


class CursorPayloadTests(PayloadTests, unittest.TestCase):
    provider = prepare.PROVIDERS["cursor"]


class AntigravityPayloadTests(PayloadTests, unittest.TestCase):
    provider = prepare.PROVIDERS["antigravity"]


class CursorProvenanceTests(ProvenanceTests, unittest.TestCase):
    provider = prepare.PROVIDERS["cursor"]


class AntigravityProvenanceTests(ProvenanceTests, unittest.TestCase):
    provider = prepare.PROVIDERS["antigravity"]


class CursorRequestTests(RequestTests, unittest.TestCase):
    provider = prepare.PROVIDERS["cursor"]


class AntigravityRequestTests(RequestTests, unittest.TestCase):
    provider = prepare.PROVIDERS["antigravity"]


class CursorMediaRequestTests(MediaRequestTests, unittest.TestCase):
    provider = prepare.PROVIDERS["cursor"]


class AntigravityMediaRequestTests(MediaRequestTests, unittest.TestCase):
    provider = prepare.PROVIDERS["antigravity"]


class StageTests(unittest.TestCase):
    def test_inspection_reuses_the_reviewed_cli_for_the_publish_step(self):
        with tempfile.TemporaryDirectory(prefix="native-provider-stage-test-") as directory:
            root = pathlib.Path(directory)
            cli = root / "cli" / "cadencr"
            cli.parent.mkdir()
            cli.write_bytes(b"reviewed CLI")
            args = argparse.Namespace(provider="antigravity", source_commit=SOURCE, source_repo=root,
                                      request_sha256="0" * 64, output=root / "stage", cli_directory=cli.parent)
            policy = {"author_cli_sha256": prepare.digest(cli.read_bytes())}
            with patch.object(stage, "validate_context", return_value=policy), \
                    patch.object(stage, "download"), \
                    patch.object(stage, "prepare", return_value="b" * 64) as prepare_release, \
                    patch.object(stage.subprocess, "check_output", return_value=str(cli).encode()) as fetch, \
                    patch.object(stage.subprocess, "run") as run, patch.dict(stage.os.environ, {}, clear=True):
                stage.stage(args)
            fetch.assert_called_once()
            self.assertEqual(fetch.call_args.args[0][-1], str(args.cli_directory))
            self.assertEqual(prepare_release.call_args.args[0].cli, cli)
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0][:3], [str(cli), "plugin", "inspect-release"])


if __name__ == "__main__":
    unittest.main()
