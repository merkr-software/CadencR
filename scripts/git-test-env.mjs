// Tests create commits in scratch repositories. A developer who signs commits
// (`commit.gpgsign` in ~/.gitconfig) would sign those too: gpg-agent refuses
// some of them once several tests commit at the same moment ("signing failed:
// Cannot allocate memory"), and an unrelated test fails.
const SIGNING_KEYS = ["commit.gpgsign", "tag.gpgsign"];

/** `env` with Git signing off for every git child, whatever the user's configuration says. */
export function withoutGitSigning(env) {
  const next = { ...env };
  let count = Number.parseInt(next.GIT_CONFIG_COUNT ?? "0", 10) || 0;
  // The last entry of a key wins.
  const current = new Map(
    Array.from({ length: count }, (_, index) => [
      next[`GIT_CONFIG_KEY_${index}`]?.toLowerCase(),
      next[`GIT_CONFIG_VALUE_${index}`],
    ]),
  );
  for (const key of SIGNING_KEYS) {
    if (current.get(key) === "false") continue;
    next[`GIT_CONFIG_KEY_${count}`] = key;
    next[`GIT_CONFIG_VALUE_${count}`] = "false";
    count += 1;
  }
  next.GIT_CONFIG_COUNT = String(count);
  return next;
}
