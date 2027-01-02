//! The loop that looks after every followed pull request.
//!
//! It is level-triggered: each look starts from the recorded row and from
//! what is true now, never from the event that woke it. An event missed, or a
//! restart between two steps, costs one tick and nothing else.

use std::collections::HashMap;
use std::time::Duration;

use cadencr_conversations::automatic_prompt::opening;
use cadencr_git::forge::follow::{pushed_past, FollowedPr, PrReading};
use cadencr_git::forge::merging::same_commit;
use cadencr_git::forge::PrState;
use futures::{stream, StreamExt};
use tokio::sync::broadcast::error::RecvError;

use super::decide::{
    already_ready, next, readiness, still_announced, AttemptNow, AttemptSight, Checks, MergeSight,
    PrSight, Then,
};
use super::forge;
use super::launch::{self, Launch};
use super::memory::FollowMemory;
use super::models::{PrAutopilotReason as Reason, PrAutopilotState as State, Status};
use super::publish::save;
use super::sight;
use super::store::{self, Attempt, AttemptStatus, Change, Follow};
use crate::error::AppError;
use crate::schedules::dispatch::resolve_or_create_session;
use crate::state::SchedulesContext;

const TICK: Duration = Duration::from_secs(15);
/// Events come in bursts: a turn's end, its push, the forge's answer.
const GATHER: Duration = Duration::from_millis(300);
/// Follow-ups looked at together, so that a slow forge holds few others.
const AT_ONCE: usize = 4;
/// The startup pass resumes the turns the restart cut off first.
const STARTUP_GRACE: Duration = Duration::from_secs(10);

pub(super) const CAUSE_PREFIX: &str = "ci:";

pub fn spawn(ctx: SchedulesContext) {
    tokio::spawn(wake_on_events(ctx.clone()));
    tokio::spawn(async move {
        tokio::time::sleep(STARTUP_GRACE).await;
        let mut memories = Memories::default();
        let mut ticker = tokio::time::interval(TICK);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = ticker.tick() => {}
                () = ctx.pr_autopilots.wake.notified() => tokio::time::sleep(GATHER).await,
            }
            if crate::shared::shutdown_flag::is_shutting_down() {
                return;
            }
            if let Err(error) = look_at_all(&ctx, &mut memories).await {
                tracing::error!(%error, "could not read the followed pull requests");
            }
        }
    });
}

/// A pull request the app just read again, or a turn that began or ended.
async fn wake_on_events(ctx: SchedulesContext) {
    let mut forge = ctx.projects.git.forge_events_tx.subscribe();
    let mut statuses = ctx.conversations.session_status_tx.subscribe();
    loop {
        let feature_id = tokio::select! {
            event = forge.recv() => event.map(|snapshot| snapshot.feature_id),
            event = statuses.recv() => event.map(|status| status.feature_id),
        };
        match feature_id {
            Ok(feature_id) if !ctx.pr_autopilots.follows(feature_id) => {}
            Ok(_) | Err(RecvError::Lagged(_)) => ctx.pr_autopilots.wake.notify_one(),
            Err(RecvError::Closed) => return,
        }
    }
}

/// By activation: one turned on again starts anew.
type Memories = HashMap<String, FollowMemory>;

async fn look_at_all(ctx: &SchedulesContext, memories: &mut Memories) -> Result<(), AppError> {
    let follows = store::list(&ctx.read_pool).await?;
    ctx.pr_autopilots
        .follow_only(follows.iter().map(|follow| follow.feature_id));
    let mut known = std::mem::take(memories);
    let looks = follows.into_iter().map(|follow| {
        let mut memory = known.remove(&follow.activation).unwrap_or_default();
        async move {
            if let Err(error) = look(ctx, &follow, &mut memory).await {
                tracing::error!(follow.feature_id, %error, "could not follow a pull request");
            }
            (follow.activation, memory)
        }
    });
    *memories = stream::iter(looks)
        .buffer_unordered(AT_ONCE)
        .collect()
        .await;
    Ok(())
}

/// One look at one follow-up, and the one step it calls for.
pub(super) async fn look(
    ctx: &SchedulesContext,
    follow: &Follow,
    memory: &mut FollowMemory,
) -> Result<(), AppError> {
    if !is_active(ctx, follow.feature_id).await? {
        return turn_off(ctx, follow).await;
    }
    let draft = sight::draft(&ctx.write_pool, follow.feature_id).await?;
    let typing = memory.typing(&draft);
    let seen = observe(ctx, follow, memory).await?;
    let head_sha = match &seen.pr {
        PrSight::Known { head_sha, .. } => head_sha.clone(),
        PrSight::Unknown(_) => follow.head_sha.clone(),
    };
    let cause = format!("{CAUSE_PREFIX}{head_sha}");
    let tried = store::was_tried(&ctx.write_pool, follow.feature_id, &cause).await?;
    let step = next(follow, &seen.pr, seen.now.as_ref(), tried);
    let settled = seen
        .attempt
        .zip(step.settled)
        .map(|(attempt, settled)| (attempt.message_uuid, settled));
    let change = |status: Status| Change {
        announced: still_announced(follow, &status, &head_sha),
        status,
        attempts: step.attempts,
        head_sha: head_sha.clone(),
        settled: settled.clone(),
    };
    match (step.then, seen.known) {
        (Then::TurnOff, _) => turn_off(ctx, follow).await,
        (Then::AskMerge, Some(known)) => {
            let status = merge_status(ctx, follow, &known, memory).await;
            save(ctx, follow, change(status)).await
        }
        (Then::Repair, Some(_)) => {
            let base = change(Status::plain(State::Fixing));
            repair(ctx, follow, memory, cause, base, typing).await
        }
        (Then::Become(status), _) => save(ctx, follow, change(status)).await,
        // Both steps come from a pull request that was read.
        (Then::AskMerge | Then::Repair, None) => Ok(()),
    }
}

/// What is true now of the pull request and of the attempt under way.
struct Seen {
    attempt: Option<Attempt>,
    now: Option<AttemptNow>,
    pr: PrSight,
    known: Option<FollowedPr>,
}

async fn observe(
    ctx: &SchedulesContext,
    follow: &Follow,
    memory: &mut FollowMemory,
) -> Result<Seen, AppError> {
    let Some(attempt) = store::open_attempt(&ctx.write_pool, follow.feature_id).await? else {
        let reading = forge::read(ctx, follow, memory, false).await;
        let (pr, known) = pr_sight(follow, reading, memory);
        return Ok(Seen {
            attempt: None,
            now: None,
            pr,
            known,
        });
    };
    let sending = ctx.pr_autopilots.is_sending(&attempt.message_uuid);
    let mut sight = sight::attempt(ctx, follow, &attempt, sending, memory).await?;
    let left = sight != AttemptSight::Undelivered;
    if attempt.status == AttemptStatus::Sending && !sending && left {
        // The service stopped before it could say so.
        store::mark_working(&ctx.write_pool, &attempt.message_uuid).await?;
    }
    let finished = sight == AttemptSight::Finished;
    let fresh = finished && memory.asks_after(&attempt.message_uuid);
    let reading = forge::read(ctx, follow, memory, fresh).await;
    let (pr, known) = pr_sight(follow, reading, memory);
    let head_sha = attempt.head_sha().to_string();
    if finished && is_past(ctx, follow, memory, &head_sha).await? {
        // It pushed, and the forge does not show it yet.
        sight = AttemptSight::Working;
    }
    Ok(Seen {
        attempt: Some(attempt),
        now: Some(AttemptNow { head_sha, sight }),
        pr,
        known,
    })
}

/// Whether this machine pushed past `head_sha`, which the forge may not show.
async fn is_past(
    ctx: &SchedulesContext,
    follow: &Follow,
    memory: &mut FollowMemory,
    head_sha: &str,
) -> Result<bool, AppError> {
    let git = &ctx.projects.git;
    let past = pushed_past(git, follow.feature_id, &follow.branch, head_sha).await?;
    Ok(past && memory.awaits_push(head_sha))
}

/// Send the agent to repair a commit, unless something holds it back. `base` is
/// the change as it would be written, but for the attempt it adds.
async fn repair(
    ctx: &SchedulesContext,
    follow: &Follow,
    memory: &mut FollowMemory,
    cause: String,
    base: Change,
    typing: bool,
) -> Result<(), AppError> {
    let session_id = resolve_or_create_session(&ctx.write_pool, follow.feature_id).await?;
    let opening = opening(&ctx.conversations, session_id).await?;
    let held = sight::hold(ctx, follow, session_id, &base.head_sha, typing).await?;
    if let Some(reason) = held {
        let status = Status::waiting(reason);
        return save(ctx, follow, Change { status, ..base }).await;
    }
    if base.settled.is_some() {
        // The attempt before is closed first: one is open at a time.
        let status = Status::watching(Reason::ChecksFinishing);
        save(ctx, follow, Change { status, ..base }).await?;
        ctx.pr_autopilots.wake.notify_one();
        return Ok(());
    }
    let known = match still_red(ctx, follow, memory, &base.head_sha).await? {
        Ok(known) => known,
        Err(status) => return save(ctx, follow, Change { status, ..base }).await,
    };
    let attempts = base.attempts + 1;
    let launch = Launch::new(follow, session_id, cause, &known, attempts, opening);
    launch::start(ctx, follow, Change { attempts, ..base }, launch).await
}

/// The pull request as the forge has it right now, if this commit is still its
/// latest and still red, with no check started again. What was read may be a minute old, and a turn that
/// just ended often ends on a push.
async fn still_red(
    ctx: &SchedulesContext,
    follow: &Follow,
    memory: &mut FollowMemory,
    head_sha: &str,
) -> Result<Result<FollowedPr, Status>, AppError> {
    let moved_on = Status::watching(Reason::ChecksRunning);
    if is_past(ctx, follow, memory, head_sha).await? {
        return Ok(Err(moved_on));
    }
    let known = match forge::read(ctx, follow, memory, true).await {
        PrReading::Known(known) => *known,
        PrReading::Unknown(why) => {
            let silent = Status::watching(Reason::ForgeUnavailable);
            return Ok(Err(silent.with_detail(why)));
        }
    };
    let same = same_commit(&known.pr.head_sha, head_sha) && !known.pr.state.is_closed();
    if !same {
        return Ok(Err(moved_on));
    }
    Ok(match memory.checks(head_sha, &known.ci, false) {
        Checks::Red => Ok(known),
        Checks::Finishing => Err(Status::watching(Reason::ChecksFinishing)),
        Checks::None | Checks::Running | Checks::Green => Err(moved_on),
    })
}

fn pr_sight(
    follow: &Follow,
    reading: PrReading,
    memory: &mut FollowMemory,
) -> (PrSight, Option<FollowedPr>) {
    let known = match reading {
        PrReading::Unknown(why) => return (PrSight::Unknown(why), None),
        PrReading::Known(known) => *known,
    };
    let head_sha = known.pr.head_sha.clone();
    if head_sha.is_empty() && !known.pr.state.is_closed() {
        // Nothing would say which commit these checks are about.
        let why = "Its latest commit could not be read".to_string();
        return (PrSight::Unknown(why), None);
    }
    let believed = already_ready(follow, &head_sha);
    let sight = PrSight::Known {
        over: known.pr.state.is_closed(),
        checks: memory.checks(&head_sha, &known.ci, believed),
        head_sha,
    };
    (sight, Some(known))
}

async fn merge_status(
    ctx: &SchedulesContext,
    follow: &Follow,
    known: &FollowedPr,
    memory: &mut FollowMemory,
) -> Status {
    let pr = &known.pr;
    if pr.state == PrState::Draft {
        return Status::watching(Reason::Draft);
    }
    if let Some(status) = memory.merge(known) {
        return status;
    }
    let read = forge::merge_status(ctx, follow, known).await;
    let sight = MergeSight {
        pr,
        unresolved_threads: known.unresolved_threads,
        merge: read.as_ref().map_err(Clone::clone),
    };
    let status = readiness(&sight, already_ready(follow, &pr.head_sha));
    memory.remember_merge(known, &status);
    status
}

async fn turn_off(ctx: &SchedulesContext, follow: &Follow) -> Result<(), AppError> {
    let activation = Some(follow.activation.as_str());
    if store::remove(&ctx.write_pool, follow.feature_id, activation).await? {
        ctx.pr_autopilots
            .announce(follow.feature_id, follow.pr_number, None);
    }
    Ok(())
}

pub(super) async fn is_active(ctx: &SchedulesContext, feature_id: i64) -> Result<bool, AppError> {
    let status: Option<String> = sqlx::query_scalar("SELECT status FROM features WHERE id = ?")
        .bind(feature_id)
        .fetch_optional(&ctx.write_pool)
        .await?;
    Ok(status.as_deref() == Some("active"))
}

impl Attempt {
    /// The commit whose checks it answers.
    fn head_sha(&self) -> &str {
        self.cause.strip_prefix(CAUSE_PREFIX).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::atomic::Ordering::Relaxed;

    use cadencr_conversations::automatic_prompt::Delivery;
    use cadencr_conversations::restart_continuations::record_user_stop;
    use cadencr_conversations::test_support::fixture;
    use cadencr_git::forge::merging::MergeReadiness;
    use cadencr_git::forge::{CiCheck, CiRollup, CiState};
    use sqlx::SqlitePool;

    use super::*;
    use crate::pr_autopilot::locked;
    use crate::pr_autopilot::memory::{PUSH_SHOWN, SETTLE, TYPING, UNLISTED_AGE};
    use crate::pr_autopilot::models::PrAutopilotNotice;
    use crate::pr_autopilot::test_support::{check, followed, merge_status, red};

    /// A conversation whose repository is on the branch of pull request 7,
    /// and a forge that says what the test makes it say.
    struct Case {
        ctx: SchedulesContext,
        pool: SqlitePool,
        feature_id: i64,
        session_id: i64,
        head: String,
        memory: FollowMemory,
        folder: tempfile::TempDir,
    }

    fn git(dir: &Path, args: &[&str]) -> String {
        let identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
        let output = std::process::Command::new("git")
            .args(identity)
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(output.status.success(), "git {args:?}: {output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }

    impl Case {
        async fn new() -> Self {
            let (pool, project_id, feature_id) = fixture().await;
            let folder = tempfile::tempdir().unwrap();
            let dir = folder.path();
            git(dir, &["init", "-q", "-b", "feature/x"]);
            git(dir, &["commit", "-q", "--allow-empty", "-m", "first"]);
            let head = git(dir, &["rev-parse", "HEAD"]);
            sqlx::query("UPDATE projects SET path = ? WHERE id = ?")
                .bind(dir.to_str().unwrap())
                .bind(project_id)
                .execute(&pool)
                .await
                .unwrap();
            let session_id = resolve_or_create_session(&pool, feature_id).await.unwrap();
            store::enable(&pool, feature_id, 7, "feature/x")
                .await
                .unwrap();
            Self {
                ctx: SchedulesContext::quiet(pool.clone()),
                pool,
                feature_id,
                session_id,
                head,
                memory: FollowMemory::default(),
                folder,
            }
        }

        /// The forge says this, and the app has read it.
        fn forge_says(&self, head: &str, ci: CiRollup) {
            self.forge_moves_to(head, ci);
            let forge = &self.ctx.pr_autopilots.forge;
            *forge.read.lock().unwrap() = forge.now.lock().unwrap().clone();
        }

        /// The forge says this, and the app has not read it yet.
        fn forge_moves_to(&self, head: &str, ci: CiRollup) {
            *self.ctx.pr_autopilots.forge.now.lock().unwrap() = Some(followed(head, ci));
        }

        /// This machine pushed, as its own copy of the remote branch says.
        fn pushes_a_fix(&self) {
            let dir = self.folder.path();
            git(dir, &["commit", "-q", "--allow-empty", "-m", "fix"]);
            git(
                dir,
                &["update-ref", "refs/remotes/origin/feature/x", "HEAD"],
            );
        }

        fn forge_is_silent(&self) {
            let forge = &self.ctx.pr_autopilots.forge;
            *forge.now.lock().unwrap() = None;
            *forge.read.lock().unwrap() = None;
        }

        async fn delivery_is(&self, delivery: &str) {
            sqlx::query("UPDATE agent_messages SET delivery_state = ?")
                .bind(delivery)
                .execute(&self.pool)
                .await
                .unwrap();
        }

        /// Long enough after the turn for what came of it to be final.
        async fn turn_over(&mut self) -> Follow {
            self.look().await;
            pass(Duration::from_secs(90)).await;
            self.look().await
        }

        async fn follow(&self) -> Follow {
            store::get(&self.pool, self.feature_id)
                .await
                .unwrap()
                .expect("still followed")
        }

        async fn look(&mut self) -> Follow {
            let follow = self.follow().await;
            look(&self.ctx, &follow, &mut self.memory).await.unwrap();
            self.follow().await
        }

        /// Two looks, far enough apart for the result to be believed.
        async fn settled(&mut self) -> Follow {
            self.look().await;
            pass(SETTLE).await;
            self.look().await
        }

        fn launched(&self) -> usize {
            self.ctx.pr_autopilots.outbox.sent.lock().unwrap().len()
        }

        /// What becomes of the next message, and how the user learns of it.
        async fn settles_with(&mut self, answer: Result<Delivery, AppError>) -> Follow {
            *self.ctx.pr_autopilots.outbox.answer.lock().unwrap() = Some(answer);
            assert_eq!(stands(&self.settled().await), (State::Fixing, None, 1));
            while self.follow().await.state == State::Fixing {
                tokio::task::yield_now().await;
            }
            self.follow().await
        }

        /// An attempt on the head commit, whose message the agent has.
        async fn working(&self) {
            let follow = self.follow().await;
            let claim = Change {
                status: Status::plain(State::Fixing),
                attempts: 1,
                head_sha: self.head.clone(),
                announced: false,
                settled: None,
            };
            let attempt = Attempt {
                cause: format!("{CAUSE_PREFIX}{}", self.head),
                session_id: self.session_id,
                message_uuid: "message".into(),
                status: AttemptStatus::Working,
            };
            assert!(store::claim(&self.pool, &follow, &claim, &attempt)
                .await
                .unwrap());
            self.message("user_message", "fix it", Some("message"))
                .await;
        }

        async fn message(&self, kind: &str, content: &str, uuid: Option<&str>) {
            sqlx::query(
                "INSERT INTO agent_messages (session_id, role, content, message_type, message_uuid)
                 VALUES (?, 'x', ?, ?, ?)",
            )
            .bind(self.session_id)
            .bind(content)
            .bind(kind)
            .bind(uuid)
            .execute(&self.pool)
            .await
            .unwrap();
        }

        async fn session_is(&self, status: &str) {
            sqlx::query("UPDATE agent_sessions SET status = ? WHERE id = ?")
                .bind(status)
                .bind(self.session_id)
                .execute(&self.pool)
                .await
                .unwrap();
        }
    }

    /// Moves the clock, without leaving it stopped for the database.
    async fn pass(duration: Duration) {
        tokio::time::pause();
        tokio::time::advance(duration).await;
        tokio::time::resume();
    }

    fn stands(follow: &Follow) -> (State, Option<Reason>, i64) {
        (follow.state, follow.reason, follow.attempts)
    }

    #[tokio::test]
    async fn a_red_commit_sends_the_agent_once_even_across_a_restart() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        let first = case.look().await;
        assert_eq!(
            stands(&first),
            (State::Watching, Some(Reason::ChecksFinishing), 0)
        );
        pass(SETTLE).await;
        assert_eq!(stands(&case.look().await), (State::Fixing, None, 1));
        let cause = format!("{CAUSE_PREFIX}{}", case.head);
        assert!(store::was_tried(&case.pool, case.feature_id, &cause)
            .await
            .unwrap());

        // Another process finds the same red commit: nothing more goes out.
        while case.launched() == 0 || !locked(&case.ctx.pr_autopilots.sending).is_empty() {
            tokio::task::yield_now().await;
        }
        case.session_is("running").await;
        case.memory = FollowMemory::default();
        assert_eq!(stands(&case.settled().await), (State::Fixing, None, 1));
        assert_eq!(case.launched(), 1);
    }

    #[tokio::test]
    async fn a_launch_that_fails_hands_back_until_the_user_asks_again() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        let mut changes = case.ctx.pr_autopilots.subscribe();
        let handed = case
            .settles_with(Err(AppError::BadRequest("no agent".into())))
            .await;
        assert_eq!(
            stands(&handed),
            (State::HandedOver, Some(Reason::LaunchFailed), 0)
        );
        assert!(handed.detail.unwrap().contains("no agent"));
        let mut notices = Vec::new();
        while let Ok(event) = changes.try_recv() {
            notices.extend(event.notice);
        }
        assert_eq!(notices, [PrAutopilotNotice::HandedOver]);

        case.memory = FollowMemory::default();
        assert_eq!(case.settled().await.state, State::HandedOver);
        assert_eq!(case.launched(), 1);

        assert!(store::resume(&case.pool, case.feature_id).await.unwrap());
        assert_eq!(stands(&case.settled().await), (State::Fixing, None, 1));
        assert_eq!(case.launched(), 2);
    }

    #[tokio::test]
    async fn a_message_the_user_overtook_costs_no_attempt() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        let waiting = case.settles_with(Ok(Delivery::Superseded)).await;
        assert_eq!(
            stands(&waiting),
            (State::Waiting, Some(Reason::AgentBusy), 0)
        );
        assert_eq!(stands(&case.settled().await), (State::Fixing, None, 1));
    }

    #[tokio::test]
    async fn nothing_is_sent_while_the_conversation_is_taken() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        let waiting = |follow: &Follow| {
            assert_eq!((follow.state, follow.attempts), (State::Waiting, 0));
            follow.reason.unwrap()
        };

        case.session_is("running").await;
        let follow = case.settled().await;
        assert_eq!(waiting(&follow), Reason::AgentBusy);

        case.session_is("completed").await;
        sqlx::query(
            "INSERT INTO agent_session_prompt_queue (session_id, content) VALUES (?, 'next')",
        )
        .bind(case.session_id)
        .execute(&case.pool)
        .await
        .unwrap();
        let follow = case.look().await;
        assert_eq!(waiting(&follow), Reason::QueuedMessages);
        sqlx::query("DELETE FROM agent_session_prompt_queue")
            .execute(&case.pool)
            .await
            .unwrap();

        sqlx::query("INSERT INTO feature_settings (feature_id, key, value) VALUES (?, 'draft_prompt', 'wait')")
            .bind(case.feature_id)
            .execute(&case.pool)
            .await
            .unwrap();
        let follow = case.look().await;
        assert_eq!(waiting(&follow), Reason::UserTyping);

        git(case.folder.path(), &["checkout", "-q", "-b", "other"]);
        let follow = case.look().await;
        assert_eq!(waiting(&follow), Reason::OtherBranch);
        git(case.folder.path(), &["checkout", "-q", "feature/x"]);
        let commit = ["commit", "-q", "--allow-empty", "-m", "mine"];
        git(case.folder.path(), &commit);
        let follow = case.look().await;
        assert_eq!(waiting(&follow), Reason::UnpushedCommits);
        assert_eq!(case.launched(), 0);

        // Free again: the draft is left as it was.
        git(case.folder.path(), &["reset", "-q", "--hard", "HEAD~1"]);
        pass(TYPING).await;
        assert_eq!(stands(&case.look().await), (State::Fixing, None, 1));
    }

    #[tokio::test]
    async fn a_limit_holds_the_attempt_until_its_reset() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        case.message("error", "limit reached", None).await;
        sqlx::query(
            "INSERT INTO quota_pauses
                 (feature_id, session_id, provider, resets_at, last_user_message_id)
             SELECT ?, ?, 'a', unixepoch() + 3600, MAX(id) FROM agent_messages",
        )
        .bind(case.feature_id)
        .bind(case.session_id)
        .execute(&case.pool)
        .await
        .unwrap();
        let limited = (State::Waiting, Some(Reason::UsageLimit), 0);
        assert_eq!(stands(&case.settled().await), limited);
        assert_eq!(stands(&case.look().await), limited);

        sqlx::query("UPDATE quota_pauses SET resets_at = unixepoch() - 120")
            .execute(&case.pool)
            .await
            .unwrap();
        assert_eq!(stands(&case.look().await), (State::Fixing, None, 1));
    }

    #[tokio::test]
    async fn an_attempt_follows_its_turn_to_its_end() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        case.session_is("running").await;
        assert_eq!(stands(&case.settled().await), (State::Fixing, None, 1));

        case.session_is("completed").await;
        case.message("text", "Not in the code.", None).await;
        assert_eq!(stands(&case.look().await), (State::Fixing, None, 1));
        pass(Duration::from_secs(20)).await;
        assert_eq!(
            stands(&case.look().await),
            (State::HandedOver, Some(Reason::NoPush), 1)
        );
    }

    #[tokio::test]
    async fn a_push_ends_the_attempt_and_green_starts_over() {
        let mut case = Case::new().await;
        case.working().await;
        let running = CiRollup::from_checks(vec![CiCheck {
            url: None,
            ..check("unit", CiState::Running)
        }]);
        case.forge_says("next-commit", running);
        assert_eq!(
            stands(&case.look().await),
            (State::Watching, Some(Reason::ChecksRunning), 1)
        );
        assert_eq!(
            store::open_attempt(&case.pool, case.feature_id)
                .await
                .unwrap(),
            None
        );

        let green = CiRollup::from_checks(vec![check("unit", CiState::Passing)]);
        case.forge_says("next-commit", green);
        // The forge is asked whether it would merge, and does not answer here.
        assert_eq!(
            stands(&case.settled().await),
            (State::Watching, Some(Reason::ForgeUnavailable), 0)
        );
    }

    #[tokio::test]
    async fn a_fix_the_forge_got_from_elsewhere_is_not_repaired() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.look().await;
        pass(SETTLE).await;
        let running = CiRollup::from_checks(vec![check("unit", CiState::Running)]);
        case.forge_moves_to("fixed-there", running);
        let moved_on = (State::Watching, Some(Reason::ChecksRunning), 0);
        assert_eq!(stands(&case.look().await), moved_on);
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn a_fix_pushed_from_here_is_not_repaired_before_the_forge_shows_it() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.look().await;
        pass(SETTLE).await;
        case.pushes_a_fix();
        let moved_on = (State::Watching, Some(Reason::ChecksRunning), 0);
        assert_eq!(stands(&case.look().await), moved_on);
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn a_check_started_again_is_waited_for() {
        let mut case = Case::new().await;
        let both = |second| {
            CiRollup::from_checks(vec![check("unit", CiState::Failing), check("lint", second)])
        };
        case.forge_says(&case.head, both(CiState::Failing));
        case.look().await;
        pass(SETTLE).await;
        case.forge_moves_to(&case.head, both(CiState::Running));
        assert_eq!(
            stands(&case.look().await),
            (State::Watching, Some(Reason::ChecksFinishing), 0)
        );
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn the_end_of_a_turn_has_the_forge_asked_again() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        case.look().await;
        let running = CiRollup::from_checks(vec![check("unit", CiState::Running)]);
        case.forge_moves_to("its-fix", running);
        pass(Duration::from_secs(20)).await;
        assert_eq!(
            stands(&case.look().await),
            (State::Watching, Some(Reason::ChecksRunning), 1)
        );
    }

    #[tokio::test]
    async fn a_push_the_forge_does_not_show_yet_is_not_an_empty_hand() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        case.pushes_a_fix();
        assert_eq!(stands(&case.turn_over().await), (State::Fixing, None, 1));
        // Never shown: the branch was moved back from elsewhere.
        pass(PUSH_SHOWN).await;
        assert_eq!(
            stands(&case.look().await),
            (State::HandedOver, Some(Reason::NoPush), 1)
        );
    }

    #[tokio::test]
    async fn a_pull_request_no_longer_listed_is_not_asked_for_at_each_look() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.ctx.pr_autopilots.forge.unlisted.store(true, Relaxed);
        let asked = |case: &Case| case.ctx.pr_autopilots.forge.asked.load(Relaxed);
        case.look().await;
        case.look().await;
        assert_eq!(asked(&case), 1);
        pass(UNLISTED_AGE).await;
        case.look().await;
        // Once because it aged, once more before sending the agent.
        assert_eq!(asked(&case), 3);
        assert_eq!(case.follow().await.state, State::Fixing);
    }

    #[tokio::test]
    async fn ready_is_said_once_even_if_the_forge_goes_silent() {
        let mut case = Case::new().await;
        let green = || CiRollup::from_checks(vec![check("unit", CiState::Passing)]);
        let takes = merge_status(&case.head, MergeReadiness::Ready, Some(true));
        *case.ctx.pr_autopilots.forge.merge.lock().unwrap() = Some(takes);
        let mut changes = case.ctx.pr_autopilots.subscribe();
        case.forge_says(&case.head, green());
        assert_eq!(stands(&case.settled().await), (State::Ready, None, 0));

        case.forge_is_silent();
        let silent = case.look().await;
        assert_eq!(silent.reason, Some(Reason::ForgeUnavailable));
        case.forge_says(&case.head, green());
        // After a restart too.
        case.memory = FollowMemory::default();
        assert_eq!(stands(&case.settled().await), (State::Ready, None, 0));
        let mut notices = Vec::new();
        while let Ok(event) = changes.try_recv() {
            notices.extend(event.notice);
        }
        assert_eq!(notices, [PrAutopilotNotice::Ready]);
    }

    #[tokio::test]
    async fn an_agent_that_never_confirms_is_not_sent_again() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        case.delivery_is("delivery_failed").await;
        let failed = (State::HandedOver, Some(Reason::TurnFailed), 1);
        assert_eq!(stands(&case.turn_over().await), failed);
        assert_eq!(stands(&case.settled().await), failed);
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn a_stop_before_the_agent_confirms_is_still_a_stop() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        case.delivery_is("delivery_failed").await;
        record_user_stop(&case.pool, case.session_id, chrono::Utc::now())
            .await
            .unwrap();
        let stopped = (State::HandedOver, Some(Reason::UserStopped), 1);
        assert_eq!(stands(&case.look().await), stopped);
        assert_eq!(stands(&case.settled().await), stopped);
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn a_message_the_user_rewound_past_is_not_sent_again() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        sqlx::query("DELETE FROM agent_messages")
            .execute(&case.pool)
            .await
            .unwrap();
        let stopped = (State::HandedOver, Some(Reason::UserStopped), 1);
        assert_eq!(stands(&case.look().await), stopped);
        assert_eq!(stands(&case.settled().await), stopped);
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn a_stop_hands_back_and_a_red_commit_stays_untouched() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        record_user_stop(&case.pool, case.session_id, chrono::Utc::now())
            .await
            .unwrap();
        let stopped = (State::HandedOver, Some(Reason::UserStopped), 1);
        assert_eq!(stands(&case.look().await), stopped);
        assert_eq!(stands(&case.settled().await), stopped);
        assert_eq!(case.launched(), 0);
    }

    #[tokio::test]
    async fn an_attempt_cut_before_its_message_left_is_sent_again() {
        let mut case = Case::new().await;
        case.forge_says(&case.head, red("unit"));
        case.working().await;
        // The service died between the row and the message.
        sqlx::query("DELETE FROM agent_messages")
            .execute(&case.pool)
            .await
            .unwrap();
        sqlx::query("UPDATE pr_autopilot_attempts SET status = 'sending'")
            .execute(&case.pool)
            .await
            .unwrap();
        let withdrawn = case.look().await;
        assert_eq!((withdrawn.state, withdrawn.attempts), (State::Watching, 0));
        assert_eq!(stands(&case.settled().await), (State::Fixing, None, 1));
    }

    #[tokio::test]
    async fn turning_it_off_mid_step_wins() {
        let case = Case::new().await;
        case.working().await;
        let stale = case.follow().await;
        store::remove(&case.pool, case.feature_id, None)
            .await
            .unwrap();
        store::enable(&case.pool, case.feature_id, 7, "feature/x")
            .await
            .unwrap();
        let mut memory = FollowMemory::default();
        look(&case.ctx, &stale, &mut memory).await.unwrap();
        assert_eq!(
            stands(&case.follow().await),
            (State::Watching, Some(Reason::ChecksRunning), 0)
        );
    }

    #[tokio::test]
    async fn an_archived_conversation_is_no_longer_followed() {
        let case = Case::new().await;
        sqlx::query("UPDATE features SET status = 'archived'")
            .execute(&case.pool)
            .await
            .unwrap();
        let follow = case.follow().await;
        look(&case.ctx, &follow, &mut FollowMemory::default())
            .await
            .unwrap();
        assert_eq!(store::get(&case.pool, case.feature_id).await.unwrap(), None);
    }
}
