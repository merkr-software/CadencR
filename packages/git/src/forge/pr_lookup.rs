//! Resolve one pull request of a conversation's repository by number — what
//! the composer needs to turn a pasted PR link into a context chip (title,
//! branches) and offer its branch as the first prompt's base. Also the
//! conversation's own ones, as last read.

use axum::extract::{Json, Query, State};
use serde::Deserialize;
use utoipa::IntoParams;

use super::auth::forge_to_app_error;
use super::poller::refresh_feature_coalesced;
use super::provider::{CiRollup, PrStatusSnapshot, PrSummary};
use super::repository::feature_forge_context;
use crate::error::AppError;
use crate::state::GitState;

pub(super) const STATUS_STALE_MS: i64 = 60_000;

#[derive(Debug, Deserialize, IntoParams)]
pub struct PrLookupParams {
    pub feature_id: i64,
    pub pr_number: u64,
}

#[utoipa::path(get, path = "/api/git/pr/lookup", params(PrLookupParams), responses((status = 200, body = PrSummary)))]
pub async fn lookup_feature_repo_pr(
    State(state): State<GitState>,
    Query(params): Query<PrLookupParams>,
) -> Result<Json<PrSummary>, AppError> {
    let forge = feature_forge_context(&state, params.feature_id).await?;
    let pr = forge
        .provider
        .get_pr(&forge.context, params.pr_number)
        .await
        .map_err(|error| forge_to_app_error(error))?;
    Ok(Json(pr))
}

/// A proposal of the conversation, with what was last read of it.
#[derive(Debug, Clone, Copy)]
pub(super) struct ListedPr<'a> {
    pub pr: &'a PrSummary,
    /// `None` when its checks were not read.
    pub ci: Option<&'a CiRollup>,
    pub unresolved_threads: Option<u32>,
    /// Its branch is the one checked out in the conversation.
    pub is_current: bool,
}

pub(super) fn listed_pr(status: &PrStatusSnapshot, pr_number: u64) -> Option<ListedPr<'_>> {
    if let Some(pr) = status.pr.as_ref().filter(|pr| pr.number == pr_number) {
        return Some(ListedPr {
            pr,
            ci: status.ci.as_ref(),
            unresolved_threads: status.unresolved_threads,
            is_current: true,
        });
    }
    let mut others = status.other_prs.iter();
    let other = others.find(|other| other.pr.number == pr_number)?;
    Some(ListedPr {
        pr: &other.pr,
        ci: other.ci.as_ref(),
        unresolved_threads: other.unresolved_threads,
        is_current: false,
    })
}

/// One of the conversation's own proposals. The forge snapshot is what vouches
/// for them, so a request can never read or act on an arbitrary number in the
/// repository.
pub(super) fn conversation_pr(
    status: &PrStatusSnapshot,
    pr_number: u64,
) -> Result<ListedPr<'_>, AppError> {
    listed_pr(status, pr_number).ok_or_else(|| {
        AppError::BadRequest(format!(
            "#{pr_number} is not one of this conversation's pull requests"
        ))
    })
}

pub(super) async fn refresh_if_stale(state: &GitState, feature_id: i64) -> Result<(), AppError> {
    if !state
        .forge_status
        .is_fresh(feature_id, STATUS_STALE_MS)
        .await
    {
        refresh_feature_coalesced(state, feature_id, STATUS_STALE_MS).await?;
    }
    Ok(())
}
