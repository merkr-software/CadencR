// Git tells a hook which index and repository its commit uses through these
// variables, and every child inherits them.
const HOOK_GIT_VARS = ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"];

/** Child env for the checks: drop the variables git exports to hooks. */
export function checkEnv(env) {
  const next = { ...env };
  // GIT_INDEX_FILE and friends point at this commit's index; a test that runs
  // git in a scratch repository would otherwise read and write the wrong one.
  for (const key of [...HOOK_GIT_VARS, "GIT_PREFIX"]) delete next[key];
  return next;
}

/** Re-attach the hook's git index/dir variables for checks that inspect the commit's staged index. */
export function withHookGitEnv(env, hookEnv = {}) {
  const next = { ...env };
  for (const key of HOOK_GIT_VARS) {
    if (hookEnv[key] !== undefined) next[key] = hookEnv[key];
  }
  return next;
}
