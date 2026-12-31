---
name: release
description: Release Cadencr from a version tag such as v0.2.0, along with every updated tool, official plugin and the Linux alpha. The developer validates the changelog and news, then approves all the waiting publications at one single stop. Use --tools to release only tools.
argument-hint: vX.Y.Z [notes] | --tools [cadencr-tab-backend|cadencr-provider-sdk|tab-sdk|tab-kit|cli ...]
user-invocable: true
allowed-tools: Bash(git *) Bash(gh *) Bash(pnpm *) Bash(cargo *) Bash(./scripts/release.sh *) Bash(scripts/release.sh *) Bash(node scripts/release-tools.mjs *) Bash(node scripts/release-ci-status.mjs *) Bash(node scripts/release-gates.mjs *) Bash(node scripts/rerun-unassigned-jobs.mjs *) Bash(node scripts/scan-secrets.mjs *) Bash(node scripts/rehearse-plugin-releases.mjs *) Bash(node --test *) Bash(npm view *) Bash(curl -s *) Bash(curl -sI *) Bash(shasum *) Read Grep Glob Edit Write Agent
---

# Release Command

The developer does two things in a release, and you do everything else:

1. **Validate the words:** the changelog, and the news post if there is one ([step 4](#4-have-the-words-validated)).
2. **Approve the publications:** you stop once, when every publication job waits for their approval in GitHub ([step 9](#9-stop-once-with-every-approval-ready)).

## Modes

`$ARGUMENTS` selects one of two modes. Reject anything else.

- **App release:** a version tag `vX.Y.Z`, optionally followed by notes from the developer, such as an angle for the news or "without the CLI". Follow [App release](#app-release).
- **Tools only:** `--tools`, optionally followed by tool ids; every tool is considered without ids. Follow [TOOLS.md](TOOLS.md), then steps 9 and 10. There is no app version, app tag, changelog or news, so nothing to validate: the stop is the only one, unless an official page has to follow a tool to the marketplace (step T3). Start from `origin/main`, on a temporary branch: commits of the local `main` that are not pushed do not belong to this release.

Three files hold the details: [EDITORIAL.md](EDITORIAL.md) for the changelog, the guides, the news and their images, [TOOLS.md](TOOLS.md) for the crates, npm packages and CLI, [PLUGINS.md](PLUGINS.md) for the official plugins and the marketplace.

## Working on your own

### What `/release` authorizes

Running the command is the developer's go for all of this, without asking again:

- pushing straight to `main` the commits named in step 4, the preparation commit, and the fixes the release needs;
- promoting the version branch of this release into `main`;
- creating and pushing the tags of the app, the tools and the plugins. The app tag also needs the validation of step 4, since pushing it publishes the changelog;
- dispatching every release workflow for real, the Linux alpha included;
- opening and merging your own pull requests in `merkr-software/cadencr-registry`;
- renaming a version branch named like the tag, on `origin` too.

Everything that changed ships. Never ask whether to include a tool, a plugin or Linux: the answer is always yes. Notes given with the command come first.

It does not authorize:

- approving a deployment. The approval in GitHub is the developer's only control over what can never be unpublished, and your `gh` acts under their account;
- `--accept-red-ci`, another app version than the one asked for, or deleting a pushed tag or a published release;
- changing who may publish: the publication policies, the protected environments, the pinned author CLI.

### How to keep going

- **Decide, act, report.** When a choice has a sensible default, take it and list it at the stop under "Decided for you". Between the two moments, messages only give progress: they end without a question and without "tell me when".
- **Waiting is your job.** Follow CI, approvals and merges yourself, with a background command when your harness wakes you up at its end, otherwise in a bounded loop. Give it the longest timeout you can, since an approval may take a day, and start it again when it times out. Never end a turn with something left to follow and no wait running: nothing would wake you up. Never have the developer report that something is green, merged or approved: read it from GitHub.
- **Fix what breaks.** A serious review finding, a red CI, a release script that fails: correct it on `main` with its test, wait for the CI and go on. When the cause is outside the code, such as a network error or an expired artifact, dispatch or rerun the job.
- **Nothing holds up the rest.** Run independent work in parallel. Leave out a tool or a plugin you cannot get ready, and say why at the stop.

### When to stop early

Only for what the developer alone can settle, once everything independent of it is done, with every such point in one message:

- the app has a serious defect or a red CI that you could not fix, or whose fix changes what the product does;
- a real secret is in the history: it must be revoked;
- the app tag is pushed and cannot be published as it is: the release needs another version number;
- an access or a permission is refused.

## Safety rules

- **Pushing `vX.Y.Z` spends the version for good**, even if the tag or the release is deleted afterwards. `scripts/release.sh` creates the tag locally only; you push it, after every check.
- **A tool version is spent once its publish job runs, a plugin version once its tag is pushed.** crates.io and npm never take the same version twice: a bad release is yanked or deprecated, then superseded. A CLI or plugin release is immutable.
- **A test that failed is fixed, never rerun to get past it.** A job that GitHub gave no runner tested nothing. In the workflows with a macOS job, `rerun-unassigned-jobs.yml` reruns it and the two waiting scripts below wait for that; in the others, dispatch again.

## App release

`TAG` is the version tag of the arguments, and `VERSION` is `${TAG#v}`.

### 1. Read the range

- Work on `main`, clean and up to date: `git fetch --tags origin`. Commits of `main` that are not pushed yet ship with the release: name them in step 4. When another worktree has `main` checked out, work on a temporary branch that starts from it, and push with `git push origin HEAD:main`. After the release, bring that `main` up to date with `git -C <its worktree> merge --ff-only origin/main`, or report that it refused.
- For a new `X.Y.0`, the version branch, `release/X.Y` or an older one named like the tag, may still hold features of this version. When `main` lacks some of its commits, merge it into your local `main` with `git merge --no-ff`, and name it in step 4 with the features it brings, those that look unfinished first: the changelog the developer validates then covers them. A patch never takes a version branch: what is on it waits for its own version.
- The previous release is `git tag --list 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1`. Read `git log --oneline "$PREVIOUS_TAG..HEAD"`.
- `scripts/release.sh` refuses a branch named like the tag. Rename it to `release/X.Y`: locally now, and on `origin` after step 4 with `gh api -X POST "repos/{owner}/{repo}/branches/$TAG/rename" -f new_name=release/X.Y`. That keeps the pull requests that target it open, which deleting it would close.

### 2. Decide what ships

- **Tools:** steps T1 and T2 of [TOOLS.md](TOOLS.md). A tool never takes the app version.
- **Official plugins:** step P1 of [PLUGINS.md](PLUGINS.md), against the source being released.
- **Linux alpha:** always, once the app is out.
- **Light naming models.** Auto-naming runs on the `light_model` each built-in declares in `packages/agents/src/providers/registry/builtin_metadata.rs` (Claude `haiku`, Codex `gpt-6-luna`). A missing id silently names on the provider's default, expensive model. For each one:
  - the provider's live catalog still lists it: `GET /api/agent-catalog` on a running service (or `codex app-server` `model/list`, `claude` model aliases);
  - it is still the cheapest model that names well, compared with the newer small models of that catalog. Otherwise update the id, and the `a_retired_light_model_falls_back_to_the_default` test in `packages/agents/src/selection.rs`, in the preparation;
  - for Codex, one naming on a QA run (`pnpm qa:up`, `POST /api/features/{id}/auto-name`) keeps `input_tokens` around 5.3K in the `auto-name: drain exiting` line of the service log. A jump (it was ~24K before the lean naming thread) means Codex renamed an override of `packages/codex/src/naming.rs`: unknown keys are ignored, not rejected.

  Mention this check at the stop only when it changed something.

### 3. Write the words

Follow [EDITORIAL.md](EDITORIAL.md): the changelog section, the guides, and a finished news post with its visuals for a minor or major version. A patch has no news post. Propose the angle yourself; the developer corrects it.

### 4. Have the words validated

Show them as soon as they are ready, and only them:

- the changelog section, in full;
- the news post, open on the local landing site with its URL, and its angle in one sentence. For a patch, one line saying that there is none;
- the guides you added, or that none is needed;
- the version branch you promoted, with its features, and the commits of `main` that are not pushed yet, if any.

Versions, tools, plugins and checks do not belong here. Say in one line what their agreement starts: `main` is pushed, which puts the news and the new version on the landing site before the app is out, then the app tag publishes the changelog. End with the one question of the release: does it suit them, or what should change?

Nothing leaves the machine before the answer. Go on with step 5 in the same turn, and end that turn with this message again, complete, if the answer has not come.

Apply corrections and go on. Show the result again only when they asked to see it, or when you rewrote or redrew a large part. Their agreement is also the go for the app tag.

### 5. Prepare on the machine

- **Versions.** Run `pnpm release:prepare "$TAG"` with one `--tool <id>=<version>` per tool and one `--plugin <id>=<version>` per native provider or page that ships, for example `pnpm release:prepare v0.19.0 --tool cli=0.16.0 --plugin provider-cursor=0.1.7`.
  - It finds every version record, refreshes the lockfiles and rebuilds the official pages to record their digests. Never edit those by hand: a forgotten record broke several releases. Themes, tabs and language servers are not in it: step P2 says how to bump them.
  - It is safe to repeat. When it names a page that changed without a bump, add that `--plugin page-…` and run it again.
  - Step T3 says which written requirements stay by hand.
- **Landing.** The site reads its version from `packages/landing/package.json`. Replace any version label written elsewhere in its source.
- **Security and regression review.** Have a separate agent, or do it yourself without subagents, inspect `PREVIOUS_TAG..HEAD` for secrets, release signing, updater behavior, migrations, data loss, authentication and authorization, command execution and provider boundaries. Fix every serious finding now, with a test. List the minor ones you leave as known defects at the stop.
- **Commit** `chore: prepare release vX.Y.Z`, with the changelog, the news, the versions, the lockfiles and the page digests. Fixes to the code are commits of their own. A correction that comes later is one more commit.
- **Secrets.** Then run `node scripts/scan-secrets.mjs`, which reads the commits: once pushed, a real secret has to be revoked.

### 6. Land it on `main`

- Fetch first. If `origin/main` moved, bring its commits in, add what they change for users to the changelog, and do step 2 again for them. Show the added lines at the stop rather than asking again: the release page can still be edited.
- Push to `main` directly, not through a pull request. GitHub may report that the required check was bypassed: the pre-commit hook ran it.
- Run `node scripts/release-ci-status.mjs --wait`: this CI is the last full test of what the tag ships. It exits 0 once green, and 3 when it cannot become so on its own. Fix what failed. Only when `node scripts/rerun-unassigned-jobs.mjs --dry-run <run id>` says that nothing but a runner was missing, rerun it with `gh run rerun <id> --failed`.

### 7. Publish the app

- When the app needs a plugin at launch, such as a marketplace package replacing a built-in provider, the approvals come before the tag: do steps 8 and 9 now, without Linux, and come back here once the signed catalog lists that plugin (step P5).
- Run `scripts/release.sh "$TAG"`. It checks the changelog, the version records, the branch names, the tag, the CI and the secret scan, then creates the local tag. Fix what it reports and run it again. A finding that is no secret goes in `scripts/trufflehog-allowlist.txt`, with the fingerprint it prints and a comment that does not quote the value.
- Push it: `git push origin "refs/tags/$TAG"`.
- Its build takes one to two hours: follow the `desktop-release.yml` run in the background with `node scripts/release-gates.mjs --wait end <run URL>`, and start step 8 beside it. Pushing a tag prints no URL: `gh run list --workflow desktop-release.yml --branch "$TAG" --event push --json url,status` gives it, as it does for the build of a plugin tag. The release is out when `gh release view "$TAG" --json isDraft,assets,url` shows no draft and 10 assets.
- When the run fails before publishing for a cause outside the tagged code, such as a service or the workflow file, correct that cause and publish the same tag with `gh workflow run desktop-release.yml -f release_tag="$TAG"`. It refuses an existing release, so first delete the draft the failed run may have left, never a published release. It always builds the tagged code: a fault in that code needs another version, which is an early stop.
- The `sentry` job comes after the publication. When it fails the release is complete: rerun that job alone.

### 8. Bring every publication to its gate

Start all of this at once, from the commit that carries the app tag:

- **Tools:** step T4 of [TOOLS.md](TOOLS.md).
- **Plugins:** steps P3 and P4 of [PLUGINS.md](PLUGINS.md), up to the dispatched publication.
- **Linux alpha:** once the app is published, `gh workflow run desktop-linux-release.yml -f release_tag="$TAG"`. It has no gate. It ends with 8 assets on the prerelease `$TAG-linux-alpha`, `$TAG` still `Latest`, and a "Linux (alpha)" link in the notes of `$TAG`.

Keep the URL of each run. When the CLI ships, push nothing to `main` until its run has ended (step T4).

### 9. Stop once, with every approval ready

```bash
node scripts/release-gates.mjs --wait gate <publish run URL> ...
```

It returns when no run is still on its way, and prints the table of the approvals. On exit 3 a run failed: fix it and wait again, or leave it out. The app and Linux builds have nothing to approve, so do not hold the stop for them.

**Before you send the message, start the waits of step 10 in the background:** they are what wakes you up once the developer has approved. If your harness has no background wait, send the message without ending the turn and follow the runs in a loop.

Then send one message, complete on its own:

1. **To approve:** one row per run with its link, version, environment and what it publishes. Add how: open the run, "Review deployments", tick the environment, approve. Give the order of the waves when P4 asks for some.
2. **Already out or on its way:** the app, with its release or run link, and Linux, which you start as soon as the app is out.
3. **Decided for you:** the versions with a one-line reason each, what was left out and why, what changed since step 4.
4. **Known defects** that ship.
5. **What comes next:** you carry on alone after the approvals, no reply needed. When a plugin ships, two more clicks follow for the marketplace, which can only sign files that are already published.

When nothing waits for an approval, there is no stop: go to step 10.

### 10. Finish

- Follow the approvals with one `node scripts/release-gates.mjs --wait end <run URL> ...` for the tools and one for the plugins that go to the marketplace together. It exits 0 when they are all published, and 3 as soon as one is not: deal with that one, and start the wait again with the others.
  - **Refused:** the developer does not want it. Leave it out.
  - **Failed:** read its log, fix the cause and dispatch it again. It needs a new approval: ask for it in one message once it waits.
- Follow the app too if it was not out at the stop, and dispatch Linux as soon as it is.
- Verify the app and the Linux alpha (steps 7 and 8), the tools (T5) and the plugins (P4), then take the plugins to the marketplace (P5).
- Check the changelog images: their URLs exist only since the tag.

Then report:

1. `Release`: the previous version, the app and Linux URLs with their asset counts, the news post.
2. `Tools` and `Official plugins`: each version, where it is published, its state in the marketplace, or why it was left out.
3. `Security review`: what was found and fixed.
4. `Left to you`: what needs a person, such as `docs/qa/LINUX_RELEASE_CHECKLIST.md` before `LINUX_ALPHA_RELEASE` in `packages/landing/src/lib/downloads.ts` names this version, an active version branch that has to receive `main`, or the next one to create.
