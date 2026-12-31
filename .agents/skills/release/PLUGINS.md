# Official plugin release flow

Official plugins maintained in this repository have independent versions and GitHub
release tags. Users install the packages through the signed marketplace catalog.
The [plugin release runbook](../../../plugins/RELEASING.md) holds the publication
policy, and the [release skill](SKILL.md#working-on-your-own) what you may do without
asking.

## P1. Detect

- Discover candidates in the source being released. Inspect Cursor
  and Antigravity in `plugins/providers/` and the official entries with a supported
  release path in `plugins/release-policy.json`. Read each package template for
  its version and `package.host.compatibility.min_app_version`. An entry with
  `preparation: READY` still needs the applicable publication policy and approvals.
- Reuse the fetched tags and a single paginated GitHub release inventory.
  Native providers, themes and tabs use `plugins/<kind>-<id>/v<version>`.
  Allowlisted LSP packages use `lsp-<id>-v<version>` as defined in
  `scripts/official_plugin_tags.py`. Verify the candidate tags and their expected
  release assets with `gh release view <tag> --json isDraft,isPrerelease,assets,url`.
  Treat API failures as an unknown status until resolved.
- Compare the intended package with the tagged source, even when the tag predates
  the app release range. Inspect shipped code and assets, native build inputs
  and relevant shared SDK or lockfile changes, or the policy's mapped inputs
  for tracked payloads. Use the current version for an untagged first release
  or update when it is higher than any prior version. If the intended package
  changed since its current version was tagged, take a new version with
  the [semver guidance](TOOLS.md#t2-choose-the-versions).
- Resume an unpublished tag or a matching draft from the exact tagged source
  when it matches the intended package. For tracked payloads, the tagged
  `plugins/release-policy.json` must also match the trusted `main` policy
  byte for byte. When that check fails, or a published release conflicts, take a
  new version from reviewed source. Preserve existing tags and assets.
- Every plugin that changed ships. Also resume at P5 the published packages that the
  signed catalog does not list yet. For each one, note its last and new version, its
  minimum app and the reason, for the stop.
- A minimum app version above the app being released is a mistake to correct. A plugin
  the app needs at launch moves the approvals before the app tag
  ([step 7](SKILL.md#7-publish-the-app)).

## P2. Prepare the versions

- `pnpm release:prepare --plugin <id>=<version>` sets every version record of a
  native provider (`provider-cursor`, `provider-antigravity`) or a page
  (`page-github-issues`), then the lockfiles and page digests.
  Write the provider release notes in `scripts/native_provider_release_prepare.py`
  and run the [plugin checks](../../../plugins/README.md#separate-commands).
  For the other tracked payloads, follow the runbook to update the package template and
  its version and source bindings in the release policy. Keep minimum compatibility
  aligned with the first app that supports the package. Include these edits in
  the app release preparation commit.
- CI prepares every theme and page of the policy the way its tag would, so a
  green commit is ready to be tagged. On Linux x86_64,
  `node scripts/rehearse-plugin-releases.mjs <plugin>` does it for one of them,
  from the last commit.

## P3. Tag the source and build

- Fetch `origin/main`, verify each source commit is on it, and push the plugin tags
  at those commits, at most 3 per `git push`: GitHub Actions skips `push`
  workflows when more than three tags are pushed at once.
  Find the run of a tag with `gh run list --workflow <file> --branch <tag> --event push`.
  When resuming, verify the existing upstream tag resolves to the reviewed
  source commit before continuing.
- For Cursor and Antigravity, follow the runbook's
  [compiled provider path](../../../plugins/RELEASING.md#compiled-providers).
  The tag starts the native build: record its successful run for the exact source and provider.
- For tracked theme, tab, page or provider payloads, wait for
  `official-plugin-release.yml` to prepare the source-bound candidate where
  the workflow handles that tag. A page's run is also its `build_run` in P4.
- For an allowlisted LSP tag, wait for the `lsp-catalog-qualification.yml` run it starts,
  which builds the archives Git does not track, and record its ID. The author dispatches
  of P4 pass it as `build_run`: see the runbook's
  [built payloads](../../../plugins/RELEASING.md#built-payloads).

## P4. Inspect, then bring to the gate

1. **Inspect.** Run the inspection-only dispatch from `main` per the
   [native](../../../plugins/RELEASING.md#compiled-providers) or
   [tracked](../../../plugins/RELEASING.md#protected-manual-author-workflow)
   author procedure, all plugins in parallel, and keep the run URL each dispatch prints.
2. **Check it yourself.** Download the inspection artifact outside the checkout, which has
   to stay clean (`gh run download <id> --dir <scratch folder>`). Its `request.json` must
   name the expected repository, tag, source commit and release notes, and exactly the
   expected assets with their digests. Keep `package.json` and `submission.json` for P5.
3. **Dispatch the publication** with the SHA-256 of that `request.json` as
   `request_sha256`, without asking: both of its jobs rebuild the request and refuse
   another digest, and the publish job waits in `official-plugin-publication`. Distinct
   plugins go in parallel; never dispatch two runs for the same `tag` or `provider`.
4. **Give those runs to the stop** ([step 9](SKILL.md#9-stop-once-with-every-approval-ready)),
   with the inspection run beside each. The publications share one token: past the runbook's
   [write budget](../../../plugins/RELEASING.md#protected-manual-author-workflow), split
   the approvals into waves and name them in the message. On a rate limit, honor its
   `Retry-After` guidance.
5. **When one of them fails** for a cause outside its source, dispatch it again. When its
   source is at fault, its tag is spent: fix it, take the next version, land it on `main` and
   start again at P3, or leave the plugin for the next release when that is long. Dispatch the
   publications that are ready first: a new version changes `plugins/release-policy.json`,
   and the theme and page tags that carry the former one would then be refused.
6. **Once approved,** compare each published release and its assets with the inspection.

## P5. Put them in the marketplace

The signed catalog mirrors the published files, so this starts after the approvals and
ends with two more, in the registry's `protected-marketplace-publisher` environment.
Prepare both together so that they follow each other.

Work in a fresh clone of `merkr-software/cadencr-registry`, outside this checkout.
`cadencr` below is `pnpm rust -- run -q -p cadencr-cli --`, run from this checkout with
absolute paths. The registry accepts squash merges only.
Merge your own pull requests once their checks are green: the review is the approval of
the exact request. The registry's [authoring](../../../tooling/marketplace-registry/README.md#contributor-path)
and [operations](../../../tooling/marketplace-registry/OPERATIONS.md) guides hold the rules.

1. **Submit.** One pull request for all the plugins, with the published `package.json`
   as `packages/<id>-<version>.json` and the inspected `submission.json` as
   `submissions/<id>-<version>.json`. Check with `cadencr registry validate`,
   `validate-metadata` and `validate-submission`. If the inspection artifact expired,
   rebuild the submission from the published package, the verified tag and commit, and
   the reviewed release notes. Merge it.
2. **Request `marketplace-v2-media`,** the channel of current apps, in a second pull request:
   - `publication/previous-index.json` is the channel's current `managed-index.json`;
     check it with `cadencr registry verify-index --index publication/previous-index.json
     --public-key publication/public.pem --key-id cadencr-registry-1`;
   - `publication-request.json` takes the channel as `discovery_branch`, a window of
     13 days from now (`generated_at`, `expires_at`), and one publication per plugin
     whose `registry_commit` is the merge commit of the first pull request;
   - `cadencr registry stage-publication` downloads and checks every artifact.
3. **Dispatch it** once merged:
   `gh workflow run publish-protected-catalog.yml --repo merkr-software/cadencr-registry --ref main -f confirm-request-sha256=<SHA-256 of publication-request.json>`.
   The run stays on that commit, whatever is merged afterwards.
4. **Request `marketplace-v2-admin`,** the channel of older apps, the same way, without
   waiting for the first run. It carries neither pages nor listing media: leave pages out,
   and skip it when nothing else ships. Its run queues behind the first and reaches its
   gate when that one ends. A daily renewal can replace a queued run: dispatch it again.
   The oldest channel, `marketplace-v2`, is only renewed.
5. **Announce the approvals** in one message with both links, saying that the second
   opens when the first ends. Follow them with `node scripts/release-gates.mjs --wait end`.
6. **Verify** the exact versions in each signed catalog as published, then the managed
   install and runtime checks of each plugin on a compatible app build
   (`pnpm qa:build --marketplace`). Report a defect found there with its fix; it is for
   the plugin's next version, not for this release.
