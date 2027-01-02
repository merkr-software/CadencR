//! What GitLab's pipelines say of a merge request's latest commit.

use serde::Deserialize;

use super::{encoded_project, gitlab_get};
use crate::forge::provider::{CiCheck, CiRollup, CiState, ForgeContext, ForgeError, PrSummary};

/// The checks of `pr`'s head commit. A pipeline judges the commit it ran on:
/// right after a push the newest one is still the previous commit's, and says
/// nothing of this one.
pub(super) async fn ci_rollup(ctx: &ForgeContext, pr: &PrSummary) -> Result<CiRollup, ForgeError> {
    let project = encoded_project(ctx);
    let pipelines_url = format!(
        "{}/projects/{project}/merge_requests/{}/pipelines?per_page=5",
        ctx.api_base_url, pr.number
    );
    let pipelines: Vec<Pipeline> = ctx
        .http
        .request_json(gitlab_get(ctx, &pipelines_url))
        .await?;
    let Some(pipeline) = pipeline_of_head(ctx, &pr.head_sha, pipelines).await? else {
        return Ok(CiRollup::from_checks(Vec::new()));
    };
    let jobs_url = format!(
        "{}/projects/{project}/pipelines/{}/jobs?per_page=100",
        ctx.api_base_url, pipeline.id
    );
    let jobs: Vec<Job> = ctx.http.request_json(gitlab_get(ctx, &jobs_url)).await?;
    Ok(rollup(pipeline, jobs))
}

/// The newest pipeline that ran on `head`.
async fn pipeline_of_head(
    ctx: &ForgeContext,
    head: &str,
    pipelines: Vec<Pipeline>,
) -> Result<Option<Pipeline>, ForgeError> {
    for pipeline in pipelines {
        // GitLab leaves the commit out while it prepares the merge request.
        if head.is_empty() || pipeline.sha == head {
            return Ok(Some(pipeline));
        }
        if !pipeline.runs_on_a_merge_commit() {
            // Newest first: what follows ran on older commits still.
            return Ok(None);
        }
        let url = format!(
            "{}/projects/{}/repository/commits/{}",
            ctx.api_base_url,
            encoded_project(ctx),
            pipeline.sha
        );
        let merged: Option<Commit> = ctx
            .http
            .request_optional_json(gitlab_get(ctx, &url))
            .await?;
        if merged.is_some_and(|commit| commit.parent_ids.iter().any(|parent| parent == head)) {
            return Ok(Some(pipeline));
        }
    }
    Ok(None)
}

fn rollup(pipeline: Pipeline, jobs: Vec<Job>) -> CiRollup {
    let mut checks = jobs
        .into_iter()
        .map(|job| CiCheck {
            state: job.state(),
            name: job.name,
            url: job.web_url,
        })
        .collect::<Vec<_>>();
    // The job list has neither the child pipelines nor the jobs past its first
    // page: the pipeline's own verdict covers them.
    let verdict = ci_state(&pipeline.status);
    let told = checks.iter().any(|check| check.state == verdict);
    if checks.is_empty() || (verdict != CiState::Passing && !told) {
        checks.push(CiCheck {
            name: "Pipeline".into(),
            state: verdict,
            url: pipeline.web_url,
        });
    }
    CiRollup::from_checks(checks)
}

fn ci_state(status: &str) -> CiState {
    match status {
        "success" | "skipped" | "manual" => CiState::Passing,
        "failed" | "canceled" => CiState::Failing,
        // `created`, `pending`, `running`, …, and whatever comes next.
        _ => CiState::Running,
    }
}

#[derive(Deserialize)]
struct Pipeline {
    id: u64,
    #[serde(default)]
    sha: String,
    #[serde(default, rename = "ref")]
    git_ref: String,
    status: String,
    web_url: Option<String>,
}

impl Pipeline {
    /// A merged-results or merge-train pipeline runs on a commit GitLab made
    /// by merging the head into its target.
    fn runs_on_a_merge_commit(&self) -> bool {
        self.git_ref.starts_with("refs/merge-requests/") && !self.git_ref.ends_with("/head")
    }
}

#[derive(Deserialize)]
struct Commit {
    #[serde(default)]
    parent_ids: Vec<String>,
}

#[derive(Deserialize)]
struct Job {
    name: String,
    status: String,
    web_url: Option<String>,
    #[serde(default)]
    allow_failure: bool,
}

impl Job {
    /// A job that may fail does not fail its pipeline.
    fn state(&self) -> CiState {
        match ci_state(&self.status) {
            CiState::Failing if self.allow_failure => CiState::Passing,
            state => state,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::{json, Value};

    use super::*;
    use crate::forge::gitlab::map_merge_request;
    use crate::forge::test_support::{context, fixture, json_fixture_server};
    use crate::host::GitHost;

    async fn read(head: &str, routes: &[(&str, Value)]) -> CiRollup {
        let routes = routes
            .iter()
            .map(|(path, value)| (format!("/projects/acme%2Frepo{path}"), value.clone()))
            .collect::<HashMap<_, _>>();
        let ctx = context(json_fixture_server(routes).await, GitHost::GitLab);
        let listed = fixture("gitlab_merge_requests")[0].clone();
        let mut pr = map_merge_request(
            serde_json::from_value(listed).expect("recorded merge request"),
            GitHost::GitLab,
        );
        pr.head_sha = head.into();
        ci_rollup(&ctx, &pr).await.expect("pipelines read")
    }

    const PIPELINES: &str = "/merge_requests/23/pipelines";

    #[test]
    fn unknown_pipeline_status_is_non_terminal() {
        assert_eq!(ci_state("new_future_status"), CiState::Running);
        assert_eq!(ci_state("failed"), CiState::Failing);
        assert_eq!(ci_state("success"), CiState::Passing);
    }

    #[tokio::test]
    async fn the_pipeline_of_an_older_commit_does_not_judge_the_head() {
        let failed_before = json!([{ "id": 1, "sha": "old", "ref": "refs/merge-requests/23/head", "status": "failed" }]);
        let ci = read("new", &[(PIPELINES, failed_before.clone())]).await;
        assert_eq!(ci.state, CiState::None);

        let ci = read(
            "old",
            &[
                (PIPELINES, failed_before),
                ("/pipelines/1/jobs", json!([{ "name": "unit", "status": "failed", "web_url": "https://forge.test/1" }])),
            ],
        )
        .await;
        assert_eq!(ci.state, CiState::Failing);
        assert_eq!(ci.checks[0].name, "unit");
    }

    #[tokio::test]
    async fn a_merged_results_pipeline_judges_the_commit_it_merged() {
        let routes = [
            (
                PIPELINES,
                json!([{ "id": 2, "sha": "merged", "ref": "refs/merge-requests/23/merge", "status": "success" }]),
            ),
            (
                "/repository/commits/merged",
                json!({ "parent_ids": ["target", "head"] }),
            ),
            (
                "/pipelines/2/jobs",
                json!([{ "name": "unit", "status": "success" }]),
            ),
        ];
        assert_eq!(read("head", &routes).await.state, CiState::Passing);
        assert_eq!(read("pushed-since", &routes).await.state, CiState::None);
    }

    #[tokio::test]
    async fn a_job_allowed_to_fail_does_not_fail_the_merge_request() {
        let jobs = json!([
            { "name": "unit", "status": "success" },
            { "name": "audit", "status": "failed", "allow_failure": true },
        ]);
        let ci = read(
            "head",
            &[
                (
                    PIPELINES,
                    json!([{ "id": 3, "sha": "head", "status": "success" }]),
                ),
                ("/pipelines/3/jobs", jobs),
            ],
        )
        .await;
        assert_eq!(ci.state, CiState::Passing);
    }

    #[tokio::test]
    async fn a_failure_outside_the_job_list_still_counts() {
        let ci = read(
            "head",
            &[
                (
                    PIPELINES,
                    json!([{ "id": 4, "sha": "head", "status": "failed" }]),
                ),
                (
                    "/pipelines/4/jobs",
                    json!([{ "name": "unit", "status": "success" }]),
                ),
            ],
        )
        .await;
        assert_eq!(ci.state, CiState::Failing);
        assert_eq!(ci.checks[1].name, "Pipeline");
    }
}
