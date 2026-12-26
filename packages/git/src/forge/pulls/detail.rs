//! One pull request: its description, commits and checks.

use serde::Deserialize;
use serde_json::json;

use super::node::{PullNode, PULL_FIELDS};
use super::{PullCommit, PullDetail};
use crate::forge::github::{github_check_state, github_status_state};
use crate::forge::github_query::{
    ask, graphql_number, refusal, repository_variables, Count, Nodes,
};
use crate::forge::issues::{IssueUser, IssuesError};
use crate::forge::provider::{CiCheck, ForgeContext};

const QUERY: &str = "
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ...PullFields
      body
      baseRefOid
      viewerCanUpdate
      history: commits(last: 100) {
        totalCount
        nodes { commit { oid messageHeadline committedDate author { name user { login avatarUrl } } } }
      }
      runs: commits(last: 1) {
        nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
          ... on CheckRun { name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } }
          ... on StatusContext { context state targetUrl }
        } } } } }
      }
    }
  }
}";

#[derive(Deserialize)]
struct Data {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    pull_request: Option<Full>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Full {
    #[serde(flatten)]
    pull: PullNode,
    body: String,
    base_ref_oid: String,
    viewer_can_update: bool,
    history: History,
    runs: Nodes<RunsOf>,
}

#[derive(Deserialize)]
struct History {
    #[serde(flatten)]
    count: Count,
    #[serde(flatten)]
    commits: Nodes<CommitOf>,
}

#[derive(Deserialize)]
struct CommitOf {
    commit: Commit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    oid: String,
    message_headline: String,
    committed_date: String,
    author: Option<Author>,
}

#[derive(Deserialize)]
struct Author {
    name: Option<String>,
    user: Option<IssueUser>,
}

#[derive(Deserialize)]
struct RunsOf {
    commit: Runs,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Runs {
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
struct Rollup {
    contexts: Nodes<Run>,
}

/// A check run or, from an older integration, a commit status.
#[derive(Deserialize)]
#[serde(untagged)]
enum Run {
    #[serde(rename_all = "camelCase")]
    Check {
        name: String,
        status: String,
        conclusion: Option<String>,
        details_url: Option<String>,
        check_suite: Option<Suite>,
    },
    #[serde(rename_all = "camelCase")]
    Status {
        context: String,
        state: String,
        target_url: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Suite {
    workflow_run: Option<WorkflowRun>,
}

#[derive(Deserialize)]
struct WorkflowRun {
    workflow: Workflow,
}

#[derive(Deserialize)]
struct Workflow {
    name: String,
}

pub(super) async fn detail(ctx: &ForgeContext, number: u64) -> Result<PullDetail, IssuesError> {
    let mut variables = repository_variables(ctx);
    variables["number"] = json!(graphql_number(number)?);
    let answer = ask::<Data>(ctx, &format!("{QUERY}{PULL_FIELDS}"), &variables).await?;
    let Some(found) = answer.data.and_then(|data| data.repository?.pull_request) else {
        return Err(refusal(answer.errors));
    };
    let mut check_runs: Vec<CiCheck> = found
        .runs
        .seen()
        .filter_map(|node| node.commit.status_check_rollup)
        .flat_map(|rollup| rollup.contexts.seen())
        .map(check)
        .collect();
    check_runs.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(PullDetail {
        pull: found.pull.into_pull(),
        body_markdown: found.body,
        base_sha: found.base_ref_oid,
        can_update: found.viewer_can_update,
        commit_count: found.history.count.total_count,
        commits: found.history.commits.seen().map(commit).collect(),
        check_runs,
    })
}

fn check(run: Run) -> CiCheck {
    match run {
        Run::Check {
            name,
            status,
            conclusion,
            details_url,
            check_suite,
        } => {
            let workflow = check_suite.and_then(|suite| suite.workflow_run);
            let conclusion = conclusion.map(|value| value.to_lowercase());
            CiCheck {
                name: match workflow {
                    Some(run) if run.workflow.name != name => {
                        format!("{} / {name}", run.workflow.name)
                    }
                    _ => name,
                },
                state: github_check_state(&status.to_lowercase(), conclusion.as_deref()),
                url: details_url,
            }
        }
        Run::Status {
            context,
            state,
            target_url,
        } => CiCheck {
            name: context,
            state: github_status_state(&state.to_lowercase()),
            url: target_url,
        },
    }
}

fn commit(node: CommitOf) -> PullCommit {
    let commit = node.commit;
    PullCommit {
        sha: commit.oid,
        title: commit.message_headline,
        committed_at: commit.committed_date,
        author: commit.author.and_then(|author| {
            author.user.or(author.name.map(|login| IssueUser {
                login,
                avatar_url: None,
            }))
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::super::node::test_support::pull_node;
    use super::*;
    use crate::forge::github_query::test_support::github;
    use crate::forge::provider::CiState;

    #[tokio::test]
    async fn reads_the_description_the_commits_and_every_check() {
        let node = pull_node(
            7,
            json!({
                "body": "Keeps it", "baseRefOid": "c".repeat(40), "viewerCanUpdate": true,
                "history": {"totalCount": 140, "nodes": [{"commit": {
                    "oid": "d1", "messageHeadline": "fix: keep it", "committedDate": "2026-12-01T00:00:00Z",
                    "author": {"name": "Ada L", "user": null}
                }}]},
                "runs": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": {"nodes": [
                    {"name": "test", "status": "COMPLETED", "conclusion": "FAILURE", "detailsUrl": "https://ci.test/1",
                     "checkSuite": {"workflowRun": {"workflow": {"name": "CI"}}}},
                    {"name": "build", "status": "IN_PROGRESS", "conclusion": null, "detailsUrl": null, "checkSuite": null},
                    {"context": "preview", "state": "SUCCESS", "targetUrl": null}
                ]}}}}]}
            }),
        );
        let fake = github(vec![(
            "history:",
            json!({"data": {"repository": {"pullRequest": node}}}),
        )])
        .await;
        let read = detail(&fake.ctx, 7).await.unwrap();
        assert_eq!(read.body_markdown, "Keeps it");
        assert_eq!((read.commit_count, read.commits.len()), (140, 1));
        assert_eq!(read.commits[0].author.as_ref().unwrap().login, "Ada L");
        let checks: Vec<(&str, CiState)> = read
            .check_runs
            .iter()
            .map(|check| (check.name.as_str(), check.state))
            .collect();
        assert_eq!(
            checks,
            [
                ("CI / test", CiState::Failing),
                ("build", CiState::Running),
                ("preview", CiState::Passing)
            ]
        );
    }

    #[tokio::test]
    async fn an_issues_number_is_not_found() {
        let fake = github(vec![(
            "history:",
            json!({"data": {"repository": {"pullRequest": null}}, "errors": [{"type": "NOT_FOUND", "message": "no"}]}),
        )])
        .await;
        for number in [7, u64::from(u32::MAX)] {
            let error = detail(&fake.ctx, number).await.unwrap_err();
            assert!(matches!(error, IssuesError::NotFound));
        }
    }
}
