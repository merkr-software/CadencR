//! What the agent is told when its follow-up sends it to repair the checks:
//! the text the user would have sent by hand, then the terms of a job done
//! with nobody watching.

use cadencr_git::forge::ci_brief::{failing_checks_brief, inert};
use cadencr_git::forge::{CiRollup, PrSummary};

use super::models::MAX_ATTEMPTS;

const MAX_BRANCH_CHARS: usize = 250;

pub fn repair_brief(pr: &PrSummary, ci: &CiRollup, attempt: i64) -> String {
    let branch = inert(&pr.source_branch, MAX_BRANCH_CHARS);
    let target = inert(&pr.target_branch, MAX_BRANCH_CHARS);
    let checks = failing_checks_brief(pr, &ci.checks, true);
    format!(
        "{checks}

Cadencr sent you this because the user has it look after this pull request (attempt {attempt} \
of {MAX_ATTEMPTS}). They may not be watching.

- Commit the fix and push it to `{branch}`, and to that branch only: the checks run again on \
the push. Never push to `{target}`, never force-push, never merge the pull request.
- Never turn the checks green by disabling, skipping or weakening a test or a check.
- If this branch is behind its remote, update it first. Leave alone any change in the working \
copy that is not part of the fix.
- If you cannot find the cause, or it is not in the code (a flaky check, an outage, a missing \
secret), push nothing, stop there and explain what you found.
- Once the fix is pushed, end your turn without waiting for the checks: Cadencr watches them \
and comes back to you if they fail again."
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pr_autopilot::test_support::{pr, red};

    #[test]
    fn it_allows_one_branch_and_forbids_the_shortcuts() {
        let text = repair_brief(&pr("abc"), &red("unit"), 2);
        assert!(text.starts_with("CI is failing on Pull request #7"));
        assert!(text.contains("- `unit`"));
        assert!(text.contains("attempt 2 of 3"));
        assert!(text.contains("push it to `feature/x`, and to that branch only"));
        assert!(text.contains("Never push to `main`, never force-push, never merge"));
        assert!(text.contains("disabling, skipping or weakening a test"));
        assert!(text.contains("stop there and explain"));
    }
}
