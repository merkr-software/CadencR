import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { parse } from "yaml";
import { testTempDir } from "./test-temp-dir.mjs";

const text = readFileSync(".github/workflows/desktop-linux-release.yml", "utf8");
const workflow = parse(text);

const COMMIT_SHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function linuxAssets(version) {
  return [
    `Cadencr-${version}-x86_64.AppImage`,
    `Cadencr-${version}-amd64.deb`,
    `Cadencr-${version}-x86_64.rpm`,
    "latest-linux.yml",
    "linux-alpha-linux.yml",
    `Cadencr-${version}-linux-renderer-diagnostics.tar.gz`,
    `cadencr-server-${version}-linux-x64.tar.gz`,
    `cadencr-server-${version}-linux-x64.tar.gz.sha256`,
  ];
}

function step(job, name) {
  const found = workflow.jobs[job].steps.find((candidate) => candidate.name === name);
  assert.ok(found, `${job} has no step named ${name}`);
  return found;
}

/** Runs a step's script against a fake `gh` configured through env vars. */
function runWithFakeGh(
  script,
  {
    ghOutput = "",
    ghStatus = 0,
    notes = "",
    buildOnly = "false",
    existingTag = "none",
    existingRelease = "none",
    releasesJson = "[]",
    latestTag = "v0.15.0",
    releaseViewJson = "",
  } = {},
) {
  const scratch = mkdtempSync(join(tmpdir(), "cadencr-linux-release-"));
  try {
    const callsFile = join(scratch, "gh-calls.txt");
    const envFile = join(scratch, "github-env.txt");
    writeFileSync(callsFile, "");
    writeFileSync(envFile, "");
    writeFileSync(
      join(scratch, "gh"),
      `#!/bin/bash
printf "%s\\n" "$*" >> "$GH_CALLS_FILE"
reply_status() {
  case "$1" in
    none) printf "HTTP/2.0 404 Not Found\\ngh: Not Found (HTTP 404)\\n"; exit 1 ;;
    exists) printf "HTTP/2.0 200 OK\\n"; exit 0 ;;
    error) printf "HTTP/2.0 500 Internal Server Error\\ngh: Internal Server Error (HTTP 500)\\n"; exit 1 ;;
  esac
}
case "$*" in
  "api --include repos/merkr-software/CadencR/git/ref/tags/v0.15.0-linux-alpha")
    reply_status "$GH_EXISTING_TAG"
    ;;
  "api --include repos/merkr-software/CadencR/releases/tags/v0.15.0-linux-alpha")
    reply_status "$GH_EXISTING_RELEASE"
    ;;
  "api repos/merkr-software/CadencR/releases?per_page=100 --paginate")
    printf "%s\\n" "$GH_RELEASES_JSON"
    exit 0
    ;;
  "api repos/merkr-software/CadencR/commits/v0.15.0 --jq .sha")
    printf "%s\\n" "$GH_COMMIT_SHA"
    exit 0
    ;;
  "api --method POST repos/merkr-software/CadencR/git/refs"*)
    printf "%s\\n" "$GH_COMMIT_SHA"
    exit 0
    ;;
  "api repos/merkr-software/CadencR/releases/latest --jq .tag_name")
    printf "%s\\n" "$GH_LATEST_TAG"
    exit 0
    ;;
  *"--json isDraft,isPrerelease,assets"*)
    printf "%s\\n" "$GH_RELEASE_VIEW_JSON"
    exit 0
    ;;
  *"--notes-file"*)
    cp "\${@: -1}" "$GH_SCRATCH/edited-notes.md"
    exit "$GH_STATUS"
    ;;
  *"--json body"*)
    printf "%s\\n" "$GH_NOTES"
    exit 0
    ;;
  *)
    printf "%b" "$GH_OUTPUT"
    exit "$GH_STATUS"
    ;;
esac
`,
      { mode: 0o700 },
    );
    // BASH_ENV would let a developer's shell profile print into the notes.
    const { BASH_ENV: _ignored, ...inherited } = process.env;
    const result = spawnSync("bash", ["-e", "-c", script], {
      env: {
        ...inherited,
        PATH: `${scratch}:${process.env.PATH}`,
        RUNNER_TEMP: scratch,
        GITHUB_ENV: envFile,
        GITHUB_REPOSITORY: "merkr-software/CadencR",
        GITHUB_SHA: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        RELEASE_TAG: "v0.15.0",
        LINUX_RELEASE_TAG: "v0.15.0-linux-alpha",
        SOURCE_COMMIT: COMMIT_SHA,
        BUILD_ONLY: buildOnly,
        GH_CALLS_FILE: callsFile,
        GH_SCRATCH: scratch,
        GH_OUTPUT: ghOutput,
        GH_STATUS: String(ghStatus),
        GH_NOTES: notes,
        GH_EXISTING_TAG: existingTag,
        GH_EXISTING_RELEASE: existingRelease,
        GH_RELEASES_JSON: releasesJson,
        GH_COMMIT_SHA: COMMIT_SHA,
        GH_LATEST_TAG: latestTag,
        GH_RELEASE_VIEW_JSON: releaseViewJson,
      },
      encoding: "utf8",
    });
    const edited = join(scratch, "edited-notes.md");
    const editedNotes = existsSync(edited) ? readFileSync(edited, "utf8") : null;
    const smoke = join(scratch, "cadencr-smoke-linux-packages.sh");
    const smokeScript = existsSync(smoke) ? readFileSync(smoke, "utf8") : null;
    return {
      result,
      calls: readFileSync(callsFile, "utf8"),
      githubEnv: readFileSync(envFile, "utf8"),
      editedNotes,
      smokeScript,
    };
  } finally {
    rmSync(scratch, { recursive: true });
  }
}

test("the Linux alpha only runs by hand, for an explicit tag, with least-privilege permissions", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(workflow.on.workflow_dispatch.inputs.release_tag.required, true);
  assert.equal(workflow.on.workflow_dispatch.inputs.build_only.default, false);
  assert.equal(workflow.env.RELEASE_TAG, "${{ inputs.release_tag }}");
  assert.equal(workflow.env.LINUX_RELEASE_TAG, "${{ inputs.release_tag }}-linux-alpha");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.jobs.publish.permissions, { contents: "write" });
  assert.match(workflow.concurrency.group, /inputs\.release_tag/);
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.deepEqual(Object.keys(workflow.jobs), ["preflight", "build", "publish", "sentry"]);
  assert.equal(workflow.jobs.build.needs, "preflight");
  const artifact = ({ steps }, action) =>
    steps.filter(({ uses }) => uses?.includes(action)).at(-1).with.name;
  assert.equal(
    artifact(workflow.jobs.sentry, "download-artifact"),
    artifact(workflow.jobs.build, "upload-artifact"),
  );
  assert.equal(workflow.jobs.publish.needs, "build");
  assert.equal(workflow.jobs.publish.if, "${{ !inputs.build_only }}");
});

test("the tag is validated before anything reads it", () => {
  const validate = step("preflight", "Validate release tag");
  assert.equal(workflow.jobs.preflight.steps[0], validate);
  for (const [tag, valid] of [
    ["v0.15.0", true],
    ["", false],
    ["main", false],
    ["v0.15.0-linux-alpha", false],
    ["v0.15.0; echo unexpected", false],
    ["v0.15.0\necho unexpected", false],
  ]) {
    const result = spawnSync("bash", ["-c", validate.run], {
      env: { ...process.env, RELEASE_TAG: tag },
      encoding: "utf8",
    });
    assert.equal(result.status === 0, valid, `${JSON.stringify(tag)}: ${result.stderr}`);
  }
  const build = workflow.jobs.build.steps;
  const checkout = build.find((candidate) => candidate.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, "refs/tags/${{ env.RELEASE_TAG }}");
});

test("preflight requires a published desktop release and fails closed on existing Linux alpha tags or errors", () => {
  const { run } = step("preflight", "Check the release can publish a Linux alpha prerelease");
  for (const [label, opts, accepted] of [
    ["clean published release", { ghOutput: "false\\t0\\n", ghStatus: 0 }, true],
    ["draft desktop release", { ghOutput: "true\\t0\\n", ghStatus: 0 }, false],
    ["desktop release already has Linux assets", { ghOutput: "false\\t1\\n", ghStatus: 0 }, false],
    ["missing desktop release", { ghOutput: "", ghStatus: 1 }, false],
    [
      "existing Linux alpha tag",
      { ghOutput: "false\\t0\\n", ghStatus: 0, existingTag: "exists" },
      false,
    ],
    [
      "existing Linux alpha release",
      { ghOutput: "false\\t0\\n", ghStatus: 0, existingRelease: "exists" },
      false,
    ],
    [
      "non-404 tag API error fails closed",
      { ghOutput: "false\\t0\\n", ghStatus: 0, existingTag: "error" },
      false,
    ],
    [
      "build_only skips existing Linux alpha tag and legacy Linux asset checks",
      { ghOutput: "false\\t4\\n", ghStatus: 0, existingTag: "exists", buildOnly: "true" },
      true,
    ],
  ]) {
    const { result, calls } = runWithFakeGh(run, opts);
    assert.equal(result.status === 0, accepted, `${label}: ${result.stderr}`);
    assert.doesNotMatch(calls, /upload|edit|delete|POST|--paginate/);
  }
});

test("the build smoke-tests the packages on the oldest supported glibc", () => {
  assert.equal(workflow.jobs.build["runs-on"], "ubuntu-22.04");
  const names = workflow.jobs.build.steps.map((candidate) => candidate.name);
  const order = [
    "Validate marketplace build configuration",
    "Build Rust service sidecar (x64)",
    "Smoke test packaged service sidecar startup",
    "Build Linux AppImage, DEB, and RPM",
    "Smoke test Linux packages",
  ].map((name) => names.indexOf(name));
  assert.ok(
    order.every((index, position) => index > (order[position - 1] ?? -1)),
    `${order}`,
  );
  assert.match(step("build", "Build Linux AppImage, DEB, and RPM").run, /--publish never/);
  assert.ok(!text.includes("--publish always"));
  assert.ok(!text.includes("PRIVATE_KEY"));
});

test("Linux smoke orchestration comes from the workflow commit and download errors are fatal", () => {
  const load = step("build", "Load Linux smoke test from workflow commit");
  const source = readFileSync("scripts/smoke-linux-packages.sh", "utf8");
  const { result, calls, smokeScript } = runWithFakeGh(load.run, {
    ghOutput: Buffer.from(source).toString("base64"),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(smokeScript, source);
  assert.match(calls, /smoke-linux-packages\.sh\?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  for (const options of [{ ghStatus: 1 }, { ghOutput: "" }]) {
    assert.notEqual(runWithFakeGh(load.run, options).result.status, 0);
  }
  const smoke = step("build", "Smoke test Linux packages");
  assert.match(smoke.run, /bash "\$RUNNER_TEMP\/cadencr-smoke-linux-packages\.sh"/);
  assert.equal(smoke["continue-on-error"], undefined);
});

test("publish validates and tags before downloading artifacts, then uploads, verifies, publishes, and links notes", () => {
  const steps = workflow.jobs.publish.steps;
  const tagIndex = steps.findIndex(
    (s) => s.name === "Create Linux alpha tag on the release commit",
  );
  const downloadIndex = steps.findIndex((s) => s.uses?.startsWith("actions/download-artifact@"));
  assert.equal(tagIndex, 0);
  assert.equal(downloadIndex, 1);
  assert.deepEqual(
    steps.slice(2).map((candidate) => candidate.name),
    [
      "Create draft Linux alpha prerelease",
      "Upload Linux alpha assets",
      "Verify uploaded Linux alpha assets",
      "Publish immutable Linux alpha prerelease",
      "Link the Linux alpha prerelease in the desktop release notes",
    ],
  );
  const upload = step("publish", "Upload Linux alpha assets").run;
  assert.match(upload, /gh release upload "\$LINUX_RELEASE_TAG"/);
  assert.doesNotMatch(upload, /gh release upload "\$RELEASE_TAG"/);
  for (const asset of linuxAssets("${version}")) {
    assert.ok(upload.includes(asset), asset);
  }
  assert.doesNotMatch(text, /AppImage\.blockmap/);
});

test("tagging resolves the release commit SHA, creates the Linux alpha tag, and refuses existing tags or drafts", () => {
  const { run } = step("publish", "Create Linux alpha tag on the release commit");
  const ok = runWithFakeGh(run);
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.match(ok.calls, /api repos\/merkr-software\/CadencR\/commits\/v0\.15\.0 --jq \.sha/);
  assert.match(
    ok.calls,
    new RegExp(
      `POST repos/merkr-software/CadencR/git/refs -f ref=refs/tags/v0\\.15\\.0-linux-alpha -f sha=${COMMIT_SHA}`,
    ),
  );
  assert.equal(ok.githubEnv.trim(), `SOURCE_COMMIT=${COMMIT_SHA}`);

  for (const opts of [
    { existingTag: "exists" },
    { releasesJson: JSON.stringify([{ id: 42, tag_name: "v0.15.0-linux-alpha" }]) },
    { existingTag: "error" },
  ]) {
    assert.notEqual(runWithFakeGh(run, opts).result.status, 0, JSON.stringify(opts));
  }
});

test("draft prerelease creation sets draft, prerelease, latest=false, and full Linux install instructions", () => {
  const { run } = step("publish", "Create draft Linux alpha prerelease");
  const created = runWithFakeGh(run);
  assert.equal(created.result.status, 0, created.result.stderr);
  assert.match(
    created.calls,
    /release create v0\.15\.0-linux-alpha .*--target b{40} --verify-tag --draft --prerelease --latest=false/,
  );
  assert.match(created.editedNotes, /## Linux \(alpha\)/);
  assert.match(created.editedNotes, /releases\/tag\/v0\.15\.0/);
  for (const command of [
    "chmod +x Cadencr-0.15.0-x86_64.AppImage",
    "sudo apt install ./Cadencr-0.15.0-amd64.deb",
    "sudo dnf install ./Cadencr-0.15.0-x86_64.rpm",
    "sudo zypper install ./Cadencr-0.15.0-x86_64.rpm",
  ]) {
    assert.ok(created.editedNotes.includes(command), command);
  }
  assert.match(created.editedNotes, /\n```bash\n[^`]+\n```\n/);
});

test("verification checks draft, prerelease, and every Linux asset in a single gh release view call", () => {
  const { run } = step("publish", "Verify uploaded Linux alpha assets");
  const viewPayload = (isDraft, isPrerelease, names) =>
    JSON.stringify({ isDraft, isPrerelease, assets: names.map((name) => ({ name })) });
  const all = linuxAssets("0.15.0");

  const ok = runWithFakeGh(run, { releaseViewJson: viewPayload(true, true, all) });
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.equal(ok.calls.trim().split("\n").length, 1, "single gh release view call");
  assert.notEqual(
    runWithFakeGh(run, { releaseViewJson: viewPayload(false, true, all) }).result.status,
    0,
  );
  assert.notEqual(
    runWithFakeGh(run, { releaseViewJson: viewPayload(true, false, all) }).result.status,
    0,
  );
  assert.notEqual(
    runWithFakeGh(run, {
      releaseViewJson: viewPayload(
        true,
        true,
        all.filter((name) => name !== "linux-alpha-linux.yml"),
      ),
    }).result.status,
    0,
  );
});

test("publishing seals the prerelease without hijacking Latest", () => {
  const { run } = step("publish", "Publish immutable Linux alpha prerelease");
  const ok = runWithFakeGh(run, { latestTag: "v0.15.0" });
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.match(
    ok.calls,
    /release edit v0\.15\.0-linux-alpha --repo merkr-software\/CadencR --draft=false --prerelease --latest=false/,
  );

  const hijacked = runWithFakeGh(run, { latestTag: "v0.15.0-linux-alpha" });
  assert.notEqual(hijacked.result.status, 0);
});

test("the desktop release notes gain one Linux alpha link and the notes step is idempotent", () => {
  const { run } = step("publish", "Link the Linux alpha prerelease in the desktop release notes");
  const first = runWithFakeGh(run, { notes: "## Added\n\n- Something." });
  assert.equal(first.result.status, 0, first.result.stderr);
  assert.match(first.editedNotes, /^## Added\n\n- Something\.\n\n## Linux \(alpha\)\n/);
  assert.equal(first.editedNotes.match(/## Linux \(alpha\)/g).length, 1);
  assert.match(first.editedNotes, /releases\/tag\/v0\.15\.0-linux-alpha/);
  assert.match(first.editedNotes, /\*\*alpha\*\*/);
  assert.match(first.calls, /release edit v0\.15\.0 --repo merkr-software\/CadencR --notes-file/);

  const again = runWithFakeGh(run, { notes: first.editedNotes });
  assert.equal(again.result.status, 0, again.result.stderr);
  assert.equal(again.editedNotes, null, "an already linked release is left alone");
  assert.doesNotMatch(again.calls, /edit/);
});

test("the Linux sidecar gets the same public marketplace pins as macOS", () => {
  const macos = readFileSync(".github/workflows/desktop-release.yml", "utf8");
  const pins = macos.match(/CADENCR_[A-Z0-9_]+: \$\{\{ vars\.[A-Z0-9_]+ \}\}/g);
  assert.ok(pins.length >= 11, `${pins.length}`);
  for (const pin of pins) assert.ok(text.includes(pin), pin);
});

test("scripts/release.sh ignores vX.Y.Z-linux-alpha tags, survives large tag lists without SIGPIPE, and exits cleanly when empty", (t) => {
  const releaseScript = readFileSync("scripts/release.sh", "utf8");
  const match = releaseScript.match(/latest_release_tag\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, "latest_release_tag function not found");
  const { BASH_ENV: _ignored, ...inherited } = process.env;

  const emptyRepo = testTempDir(t, "cadencr-release-tag-empty-");
  const emptyResult = spawnSync(
    "bash",
    [
      "-euo",
      "pipefail",
      "-c",
      `
git init -q
git -c commit.gpgsign=false -c user.email=test@example.com -c user.name=Test commit -q --allow-empty -m init
git tag v0.17.0-linux-alpha
${match[0]}
latest_release_tag
`,
    ],
    { cwd: emptyRepo, env: inherited, encoding: "utf8" },
  );
  assert.equal(emptyResult.status, 0, emptyResult.stderr);
  assert.equal(emptyResult.stdout.trim(), "");

  const manyRepo = testTempDir(t, "cadencr-release-tag-many-");
  const manyResult = spawnSync(
    "bash",
    [
      "-euo",
      "pipefail",
      "-c",
      `
git init -q
git -c commit.gpgsign=false -c user.email=test@example.com -c user.name=Test commit -q --allow-empty -m init
sha="$(git rev-parse HEAD)"
# Write >70 KiB of tag refs so an early-closing consumer would trip SIGPIPE under pipefail.
python3 - "$sha" <<'PY' | git update-ref --stdin
import sys
sha = sys.argv[1]
for i in range(1, 3000):
    print(f"create refs/tags/v0.1.{i}-linux-alpha {sha}")
print(f"create refs/tags/v0.17.0 {sha}")
print(f"create refs/tags/v0.17.0-linux-alpha {sha}")
PY
${match[0]}
latest_release_tag
`,
    ],
    { cwd: manyRepo, env: inherited, encoding: "utf8" },
  );
  assert.equal(manyResult.status, 0, manyResult.stderr);
  assert.equal(manyResult.stdout.trim(), "v0.17.0");
});
