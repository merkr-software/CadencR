#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/release.sh vX.Y.Z [--accept-red-ci]

  --accept-red-ci  create the tag although the CI of the commit is not green.
                   Only on the developer's explicit decision.
USAGE
}

fail() {
  echo "release: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "missing required command: $1"
}

release_notes_script() {
  echo "scripts/release-notes.sh"
}

run() {
  echo "+ $*" >&2
  "$@"
}

assert_clean_worktree() {
  if [ -n "$(git status --porcelain)" ]; then
    git status --short >&2
    fail "worktree must be clean before creating a release tag"
  fi
}

latest_release_tag() {
  # Drain stdin so pipefail never aborts on SIGPIPE when many tags exist, and
  # return empty output (exit 0) when no stable vX.Y.Z tag matches.
  git tag --list 'v[0-9]*' --sort=-v:refname | awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ && !found { print; found = 1 }'
}

# Not `[ -n "$(git ls-remote …)" ]`: that reads an unreachable origin as "absent".
origin_has() {
  local found
  found="$(git ls-remote origin "$1")" || fail "could not read $1 on origin"
  [ -n "$found" ]
}

assert_tag_available() {
  local tag="$1"
  local repo="$2"

  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    fail "local tag already exists: $tag"
  fi

  if origin_has "refs/tags/$tag"; then
    fail "remote tag already exists on origin: $tag"
  fi

  if gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
    fail "GitHub release already exists: $tag"
  fi
}

assert_changelog_ready() {
  local tag="$1"
  [ -f CHANGELOG.md ] || fail "CHANGELOG.md is missing"
  local tmp
  tmp="$(mktemp)"
  "$(release_notes_script)" "$tag" "$tmp"
  rm -f "$tmp"
}

assert_landing_news_ready() {
  local tag="$1"
  local version="$2"
  local news_dir="packages/landing/src/content/news"

  [ -d "$news_dir" ] || fail "landing news directory is missing: $news_dir"
  if ! grep -R -E "($tag|$version)" "$news_dir"/*.mdx >/dev/null 2>&1; then
    echo "release: no landing news article found for $tag; continuing with changelog-only notes" >&2
  fi
}

# A branch named like the tag makes `git push origin vX.Y.Z` and every other
# short name ambiguous: integration branches are `release/X.Y` (CONTRIBUTING.md).
assert_no_branch_named() {
  local tag="$1"

  if git show-ref --verify --quiet "refs/heads/$tag"; then
    fail "a local branch is named $tag: rename or delete it before tagging"
  fi
  if origin_has "refs/heads/$tag"; then
    fail "a branch of origin is named $tag: rename or delete it before tagging"
  fi
}

assert_ci_green() {
  local accept_red="$1"
  local status=0

  node scripts/release-ci-status.mjs || status=$?
  case "$status" in
    0) ;;
    3)
      [ "$accept_red" = true ] \
        || fail "wait for the CI, or fix it; --accept-red-ci overrides on the developer's decision"
      echo "release: continuing without a green CI, as --accept-red-ci asks" >&2
      ;;
    *) fail "the CI state of this commit could not be established" ;;
  esac
}

create_release_tag() {
  local tag="$1"
  local previous_tag="$2"
  local previous_hash="$3"

  run git tag -a "$tag" -m "Release $tag" -m "Previous release: $previous_tag ($previous_hash)"
}

main() {
  local accept_red=false
  if [ "$#" -eq 2 ] && [ "$2" = --accept-red-ci ]; then
    accept_red=true
  elif [ "$#" -ne 1 ]; then
    usage
    exit 2
  fi
  local tag="$1"
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "tag must match vX.Y.Z: $tag"
  local version="${tag#v}"

  require_cmd git
  require_cmd gh
  require_cmd node
  require_cmd trufflehog

  local repo_root
  repo_root="$(git rev-parse --show-toplevel)"
  cd "$repo_root"

  assert_clean_worktree
  run git fetch --tags origin

  local previous_tag
  previous_tag="$(latest_release_tag)"
  [ -n "$previous_tag" ] || fail "no previous release tag found"
  [ "$previous_tag" != "$tag" ] || fail "requested tag is already the latest local release tag"

  local previous_hash
  previous_hash="$(git rev-list -n 1 "refs/tags/$previous_tag")"
  local repo
  repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"

  assert_tag_available "$tag" "$repo"
  assert_no_branch_named "$tag"
  assert_changelog_ready "$tag"
  assert_landing_news_ready "$tag" "$version"
  run node scripts/release-versions.mjs "$version"
  assert_ci_green "$accept_red"
  run node scripts/scan-secrets.mjs
  create_release_tag "$tag" "$previous_tag" "$previous_hash"

  cat <<SUMMARY
Release preflight passed.
Previous release: $previous_tag
Previous commit:  $previous_hash
Created local tag: $tag

Next irreversible step for the agent:
  git push origin refs/tags/$tag

After pushing, do not reuse $tag if the tag or release must be deleted.
Increment the version and create a new tag instead.
SUMMARY
}

main "$@"
