//! What the tests of the follow-up start from.

use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::Mutex;

use cadencr_conversations::automatic_prompt::{AutomaticPrompt, Delivery};
use cadencr_git::forge::follow::{FollowedPr, PrReading};
use cadencr_git::forge::merging::{DeleteSourceBranch, MergeReadiness, PrApprovals, PrMergeStatus};
use cadencr_git::forge::{CiCheck, CiRollup, CiState, ForgeUser, PrState, PrSummary, ReviewState};

use super::models::{PrAutopilotReason, PrAutopilotState};
use super::store::Follow;
use crate::error::AppError;

/// Where the messages of the follow-up go in a test, and what comes of them:
/// taken by the agent, unless the test says otherwise.
#[derive(Default)]
pub struct Outbox {
    pub sent: Mutex<Vec<String>>,
    pub answer: Mutex<Option<Result<Delivery, AppError>>>,
}

impl Outbox {
    pub async fn deliver(
        &self,
        pool: &sqlx::SqlitePool,
        prompt: AutomaticPrompt,
    ) -> Result<Delivery, AppError> {
        self.sent.lock().unwrap().push(prompt.text.clone());
        let answer = self.answer.lock().unwrap().take();
        if let Some(answer) = answer {
            return answer;
        }
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content, message_type, message_uuid)
             VALUES (?, 'user', ?, 'user_message', ?)",
        )
        .bind(prompt.session_id)
        .bind(prompt.text)
        .bind(prompt.message_uuid.to_string())
        .execute(pool)
        .await?;
        Ok(Delivery::Taken)
    }
}

/// The forge in a test. It does not answer until the test makes it speak.
#[derive(Default)]
pub struct Forge {
    /// What it says now.
    pub now: Mutex<Option<FollowedPr>>,
    /// What was last read of it.
    pub read: Mutex<Option<FollowedPr>>,
    pub merge: Mutex<Option<PrMergeStatus>>,
    /// The conversation does not list the pull request.
    pub unlisted: AtomicBool,
    /// Times it was asked for on its own.
    pub asked: AtomicUsize,
}

impl Forge {
    fn says(known: &Mutex<Option<FollowedPr>>) -> PrReading {
        match known.lock().unwrap().clone() {
            Some(known) => PrReading::Known(Box::new(known)),
            None => PrReading::Unknown("no answer".into()),
        }
    }
}

pub mod source {
    use std::sync::atomic::Ordering::Relaxed;

    use super::{FollowedPr, Forge, PrMergeStatus, PrReading};
    use crate::pr_autopilot::store::Follow;
    use crate::state::SchedulesContext;

    pub async fn listed(ctx: &SchedulesContext, _: &Follow, fresh: bool) -> Option<PrReading> {
        let forge = &ctx.pr_autopilots.forge;
        if forge.unlisted.load(Relaxed) {
            return None;
        }
        if fresh {
            *forge.read.lock().unwrap() = forge.now.lock().unwrap().clone();
        }
        Some(Forge::says(&forge.read))
    }

    pub async fn unlisted(ctx: &SchedulesContext, _: &Follow) -> PrReading {
        let forge = &ctx.pr_autopilots.forge;
        forge.asked.fetch_add(1, Relaxed);
        Forge::says(&forge.now)
    }

    pub async fn merge_status(
        ctx: &SchedulesContext,
        _: &Follow,
        _: &FollowedPr,
    ) -> Result<PrMergeStatus, String> {
        let merge = ctx.pr_autopilots.forge.merge.lock().unwrap();
        merge.clone().ok_or_else(|| "no answer".into())
    }
}

pub fn followed(head_sha: &str, ci: CiRollup) -> FollowedPr {
    FollowedPr {
        pr: pr(head_sha),
        ci,
        unresolved_threads: Some(0),
        is_current: true,
    }
}

pub fn pr(head_sha: &str) -> PrSummary {
    PrSummary {
        number: 7,
        title: "Retry failed cards".into(),
        body_markdown: String::new(),
        state: PrState::Open,
        url: "https://forge.test/7".into(),
        source_branch: "feature/x".into(),
        target_branch: "main".into(),
        head_sha: head_sha.into(),
        review_state: ReviewState::None,
        author: ForgeUser {
            username: "me".into(),
            display_name: None,
            avatar_url: None,
        },
        updated_at: String::new(),
        pr_label: "Pull request".into(),
    }
}

pub fn check(name: &str, state: CiState) -> CiCheck {
    CiCheck {
        name: name.into(),
        state,
        url: None,
    }
}

pub fn red(name: &str) -> CiRollup {
    CiRollup::from_checks(vec![check(name, CiState::Failing)])
}

pub fn follow() -> Follow {
    Follow {
        feature_id: 1,
        activation: "a".into(),
        pr_number: 7,
        branch: "feature/x".into(),
        state: PrAutopilotState::Watching,
        reason: Some(PrAutopilotReason::ChecksRunning),
        detail: None,
        attempts: 0,
        head_sha: "sha-1".into(),
        announced: false,
    }
}

pub fn merge_status(
    head_sha: &str,
    readiness: MergeReadiness,
    satisfied: Option<bool>,
) -> PrMergeStatus {
    PrMergeStatus {
        pr_number: 7,
        head_sha: head_sha.into(),
        approvals: PrApprovals::from_reviewers(Vec::new(), None, satisfied),
        readiness,
        reasons: Vec::new(),
        can_merge: Some(true),
        methods: Vec::new(),
        default_method: None,
        queue: None,
        queue_entry: None,
        auto_merge: None,
        actions: Vec::new(),
        cancellable: false,
        delete_source_branch: DeleteSourceBranch {
            default: false,
            configurable: false,
            deferred: false,
        },
        fetched_at: 0,
    }
}
