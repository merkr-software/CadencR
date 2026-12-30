//! Single repo-group polling and snapshot publication.
//!
//! Polling only computes [`Publication`]s; the caller publishes them while it
//! holds the publish-order lock, so forge network calls never run under it.

use std::collections::{BTreeMap, HashMap};

use futures::{stream, StreamExt};

use super::assemble::{feature_snapshot, persist_prs, PolledPrs};
use super::matching::{matched_prs, restore_known_prs};
use super::targets::target_without_repo_snapshot;
use super::unresolved_threads::unresolved_thread_counts;
use super::{GroupFeature, RepoGroup, RepoKey};
use crate::forge::auth::{invalidate_cli_token, resolve_credentials};
use crate::forge::provider::{
    CiRollup, ForgeAuthSource, ForgeContext, ForgeError, ForgeHostConfig, ForgeProvider, PrState,
    PrStatusSnapshot,
};
use crate::forge::repository::FeatureForgeTarget;
use crate::forge::{api_base_url, effective_kind, provider_for};
use crate::refs::normalize_branch_identity;
use crate::shared::discard::IgnoreClosed;
use crate::state::GitState;

/// How many per-PR forge lookups a single repo group runs at once.
pub(super) const PR_FANOUT: usize = 4;

/// A snapshot to publish, and the branch it describes as the feature's
/// current one when it comes from a poll.
pub(super) struct Publication {
    pub(super) snapshot: PrStatusSnapshot,
    current_branch: Option<Option<String>>,
}

impl Publication {
    /// A snapshot of `branch`, the feature's current one.
    pub(super) fn of_branch(snapshot: PrStatusSnapshot, branch: String) -> Self {
        Self {
            snapshot,
            current_branch: Some(Some(branch)),
        }
    }

    /// A snapshot that did not come from polling the forge (no remote, a
    /// setup or transient error): the noted current branch stays as it is.
    pub(super) fn unpolled(snapshot: PrStatusSnapshot) -> Self {
        Self {
            snapshot,
            current_branch: None,
        }
    }
}

/// Group pollable targets by repository; the others already have their
/// snapshot.
pub(super) fn group_targets(
    targets: Vec<FeatureForgeTarget>,
    configs: &BTreeMap<String, ForgeHostConfig>,
) -> (HashMap<RepoKey, RepoGroup>, Vec<Publication>) {
    let mut groups = HashMap::<RepoKey, RepoGroup>::new();
    let mut unpolled = Vec::new();
    for target in targets {
        if let Some(snapshot) = target_without_repo_snapshot(&target) {
            unpolled.push(Publication::unpolled(snapshot));
            continue;
        }
        let single = build_single_group(target, configs);
        groups
            .entry(single.key.clone())
            .or_insert_with(|| RepoGroup {
                features: Vec::new(),
                ..single
            })
            .features
            .extend(single.features);
    }
    (groups, unpolled)
}

pub(super) fn build_single_group(
    target: FeatureForgeTarget,
    configs: &BTreeMap<String, ForgeHostConfig>,
) -> RepoGroup {
    let remote = target.remote.expect("target checked above");
    let config = configs.get(&remote.hostname).cloned();
    let kind = effective_kind(remote.host, config.as_ref());
    let api = api_base_url(&remote.hostname, kind, config.as_ref())
        .ok()
        .flatten()
        .unwrap_or_default();
    let key = RepoKey {
        hostname: remote.hostname.clone(),
        api_base_url: api,
        owner: remote.owner.clone(),
        repo: remote.repo.clone(),
        kind,
    };
    RepoGroup {
        key,
        remote,
        kind,
        config,
        features: vec![GroupFeature {
            feature_id: target.feature_id,
            tracked: target.tracked,
        }],
    }
}

async fn resolve_group_context(
    state: &GitState,
    group: &RepoGroup,
) -> Result<(&'static dyn ForgeProvider, ForgeContext), ForgeError> {
    let hostname = &group.remote.hostname;
    let provider = provider_for(group.kind).ok_or_else(|| {
        ForgeError::Configuration(format!(
            "Choose which provider {hostname} runs so Cadencr knows which API to call."
        ))
    })?;
    let api_base_url =
        api_base_url(hostname, group.kind, group.config.as_ref())?.ok_or_else(|| {
            ForgeError::Configuration(format!(
                "Set an API base URL for {hostname} before Cadencr can reach its API."
            ))
        })?;
    let credentials = resolve_credentials(
        &state.forge_auth,
        hostname,
        group.kind,
        group.config.as_ref(),
    )
    .await?
    .ok_or_else(|| {
        ForgeError::Authentication(format!(
            "Add an API token for {hostname} to load pull requests, checks, and comments."
        ))
    })?;
    let context = ForgeContext {
        remote: group.remote.clone(),
        api_base_url,
        credentials,
        http: state.forge_http.clone(),
    };
    Ok((provider, context))
}

/// Poll one repo group and return what to publish for each of its features.
pub(super) async fn poll_group(state: &GitState, group: &RepoGroup) -> Vec<Publication> {
    let hostname = &group.remote.hostname;
    let (provider, context) = match resolve_group_context(state, group).await {
        Ok(resolved) => resolved,
        Err(error) => return group_error(state, group, &error).await,
    };
    let prs = match provider.list_open_prs(&context).await {
        Ok(prs) => prs,
        Err(error) => {
            if matches!(error, ForgeError::Authentication(_))
                && context.credentials.source == ForgeAuthSource::Cli
            {
                invalidate_cli_token(hostname);
            }
            // The first real call is where an expired or wrongly-scoped token
            // surfaces, so this arm carries onboarding failures too.
            return group_error(state, group, &error).await;
        }
    };
    let mut matches = matched_prs(group, &prs);
    let detail_errors = restore_known_prs(state, group, provider, &context, &mut matches).await;
    let unique_prs = matches
        .values()
        .flatten()
        .filter(|pr| matches!(pr.state, PrState::Open | PrState::Draft))
        .map(|pr| (pr.number, pr.clone()))
        .collect::<HashMap<_, _>>();
    let ci_by_pr = stream::iter(unique_prs.values().cloned())
        .map(|pr| {
            let context = &context;
            async move {
                let number = pr.number;
                (number, provider.ci_rollup(context, &pr).await)
            }
        })
        .buffer_unordered(PR_FANOUT)
        .collect::<HashMap<u64, Result<CiRollup, ForgeError>>>()
        .await;
    let unresolved_by_pr =
        unresolved_thread_counts(provider, &context, &unique_prs, &ci_by_pr).await;
    persist_prs(state, group, &matches).await;
    let polled = PolledPrs {
        matches: &matches,
        ci_by_pr: &ci_by_pr,
        unresolved_by_pr: &unresolved_by_pr,
        fetched_at: chrono::Utc::now().timestamp_millis(),
    };
    polled_publications(state, group, &polled, &detail_errors).await
}

/// What a poll the forge answered says of each conversation. A request it left
/// unanswered on the way (a slow job list) concerns that one pull request: its
/// checks stay what they were, and the others get their news.
async fn polled_publications(
    state: &GitState,
    group: &RepoGroup,
    polled: &PolledPrs<'_>,
    detail_errors: &HashMap<i64, ForgeError>,
) -> Vec<Publication> {
    let mut publications = Vec::with_capacity(group.features.len());
    for feature in &group.features {
        let mut snapshot =
            feature_snapshot(feature, polled, detail_errors.get(&feature.feature_id));
        if snapshot.unreachable && snapshot.ci.is_none() {
            snapshot = snapshot.with_last_checks(last_answer(state, feature).await);
        }
        publications.push(Publication {
            snapshot,
            current_branch: Some(feature.tracked.first().map(|branch| branch.name.clone())),
        });
    }
    publications
}

/// Report one group-wide failure against every feature in the group. A forge
/// that did not answer has said nothing new: what it last said stays.
async fn group_error(state: &GitState, group: &RepoGroup, error: &ForgeError) -> Vec<Publication> {
    let detail = error.to_string();
    let mut publications = Vec::with_capacity(group.features.len());
    for feature in &group.features {
        let snapshot = if error.is_unreachable() {
            last_answer(state, feature)
                .await
                .kept_while_unreachable(detail.clone())
        } else {
            PrStatusSnapshot::unpolled(
                feature.feature_id,
                Some(detail.clone()),
                error.is_setup_failure(),
            )
        };
        publications.push(Publication::unpolled(snapshot));
    }
    publications
}

/// The published snapshot of `feature`, or an empty one when there is none or
/// it describes a branch the conversation has left since.
async fn last_answer(state: &GitState, feature: &GroupFeature) -> PrStatusSnapshot {
    let current = feature
        .tracked
        .first()
        .map(|branch| normalize_branch_identity(&branch.name));
    state
        .forge_status
        .get(feature.feature_id)
        .await
        .filter(|known| {
            known
                .pr
                .as_ref()
                .is_none_or(|pr| current == Some(normalize_branch_identity(&pr.source_branch)))
        })
        .unwrap_or_else(|| PrStatusSnapshot::unpolled(feature.feature_id, None, false))
}

/// Publish polled snapshots. Callers hold the publish-order lock.
pub(super) async fn publish_all(state: &GitState, publications: Vec<Publication>) {
    for publication in publications {
        if let Some(current) = publication.current_branch {
            state
                .forge_status
                .set_current_branch(publication.snapshot.feature_id, current.as_deref())
                .await;
        }
        publish(state, publication.snapshot).await;
    }
}

async fn publish(state: &GitState, snapshot: PrStatusSnapshot) {
    if state.forge_status.upsert(snapshot.clone()).await {
        state.forge_events_tx.send(snapshot).ignore_closed();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::provider::{CiState, ForgeUser, PrSummary, ReviewState};
    use crate::forge::repository::TrackedBranch;
    use crate::host::{GitHost, RemoteInfo};

    fn group(branch: &str) -> RepoGroup {
        let remote = RemoteInfo {
            host: GitHost::GitHub,
            hostname: "github.com".into(),
            web_base: "https://github.com/acme/demo".into(),
            owner: "acme".into(),
            repo: "demo".into(),
        };
        build_single_group(
            FeatureForgeTarget {
                feature_id: 1,
                branch: Some(branch.into()),
                tracked: vec![TrackedBranch {
                    name: branch.into(),
                    linked: true,
                    stored_pr: None,
                }],
                remote: Some(remote),
                error: None,
            },
            &BTreeMap::new(),
        )
    }

    fn snapshot_of(branch: &str) -> PrStatusSnapshot {
        PrStatusSnapshot {
            pr: Some(PrSummary {
                number: 12,
                title: "Demo".into(),
                body_markdown: String::new(),
                state: PrState::Open,
                url: "https://github.com/acme/demo/pull/12".into(),
                source_branch: branch.into(),
                target_branch: "main".into(),
                head_sha: "abc".into(),
                review_state: ReviewState::Approved,
                author: ForgeUser {
                    username: "me".into(),
                    display_name: None,
                    avatar_url: None,
                },
                updated_at: "2026-12-01T00:00:00Z".into(),
                pr_label: "Pull request".into(),
            }),
            ..PrStatusSnapshot::unpolled(1, None, false)
        }
    }

    async fn state_knowing(snapshot: PrStatusSnapshot) -> GitState {
        let pool = sqlx::SqlitePool::connect_lazy("sqlite::memory:").expect("lazy pool");
        let state = GitState::with_pool(pool);
        state.forge_status.upsert(snapshot).await;
        state
    }

    async fn after(state: &GitState, branch: &str, error: ForgeError) -> PrStatusSnapshot {
        let mut publications = group_error(state, &group(branch), &error).await;
        publications.remove(0).snapshot
    }

    #[tokio::test]
    async fn a_lost_network_keeps_what_the_forge_last_said() {
        let state = state_knowing(snapshot_of("feature/x")).await;
        let lost = ForgeError::Unreachable("Could not reach github.com".into());

        let kept = after(&state, "feature/x", lost.clone()).await;
        assert_eq!(kept.pr.expect("the pull request stays").number, 12);
        assert!(kept.unreachable);
        assert_eq!(kept.error.as_deref(), Some("Could not reach github.com"));

        // The conversation moved to another branch since: that pull request is
        // no longer its current one.
        let moved = after(&state, "feature/y", lost).await;
        assert_eq!(moved.pr, None);
        assert!(moved.unreachable);
    }

    /// The poll listed the pull request of `branch`, then asked for its checks.
    async fn after_checks(
        state: &GitState,
        branch: &str,
        checks: Result<CiRollup, ForgeError>,
    ) -> PrStatusSnapshot {
        after_checks_of("abc", state, branch, checks).await
    }

    async fn after_checks_of(
        head_sha: &str,
        state: &GitState,
        branch: &str,
        checks: Result<CiRollup, ForgeError>,
    ) -> PrStatusSnapshot {
        let mut listed = snapshot_of(branch).pr.expect("a pull request");
        listed.title = "Renamed".into();
        listed.head_sha = head_sha.into();
        let polled = PolledPrs {
            matches: &HashMap::from([((1, branch.to_owned()), Some(listed))]),
            ci_by_pr: &HashMap::from([(12, checks)]),
            unresolved_by_pr: &HashMap::new(),
            fetched_at: 0,
        };
        let group = group(branch);
        polled_publications(state, &group, &polled, &HashMap::new())
            .await
            .remove(0)
            .snapshot
    }

    #[tokio::test]
    async fn checks_that_never_came_keep_the_last_ones_beside_fresh_news() {
        let passing = CiRollup {
            state: CiState::Passing,
            checks: Vec::new(),
        };
        let state = state_knowing(PrStatusSnapshot {
            ci: Some(passing.clone()),
            unresolved_threads: Some(2),
            ..snapshot_of("feature/x")
        })
        .await;

        let lost = ForgeError::Unreachable("Could not reach github.com".into());
        let kept = after_checks(&state, "feature/x", Err(lost.clone())).await;
        assert_eq!(kept.pr.expect("the listed one").title, "Renamed");
        assert_eq!(kept.ci, Some(passing.clone()));
        assert_eq!(kept.unresolved_threads, Some(2));
        assert!(kept.unreachable);

        // They judged a commit: a push leaves them behind.
        let pushed = after_checks_of("def", &state, "feature/x", Err(lost.clone())).await;
        assert_eq!((pushed.ci, pushed.unresolved_threads), (None, None));

        // Nothing is made up for a pull request whose checks were never read.
        let state = state_knowing(PrStatusSnapshot::unpolled(1, None, false)).await;
        let unknown = after_checks(&state, "feature/x", Err(lost)).await;
        assert!(unknown.pr.is_some() && unknown.ci.is_none() && unknown.unreachable);

        let failed = ForgeError::Http("Forge request failed with HTTP 500".into());
        let answered = after_checks(&state, "feature/x", Err(failed)).await;
        assert!(answered.ci.is_none() && !answered.unreachable);
        let fresh = after_checks(&state, "feature/x", Ok(passing.clone())).await;
        assert_eq!((fresh.ci, fresh.error), (Some(passing), None));
    }

    #[tokio::test]
    async fn an_answer_the_forge_did_give_still_replaces_the_last_one() {
        let state = state_knowing(snapshot_of("feature/x")).await;
        let refused = ForgeError::Http("Forge request failed with HTTP 500".into());

        let snapshot = after(&state, "feature/x", refused).await;
        assert_eq!(snapshot.pr, None);
        assert!(!snapshot.unreachable);
    }
}
