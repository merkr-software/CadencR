//! An automatic resume (`restart_continuations::live`) decided while the
//! conversation was idle, sent once a prompt the user typed meanwhile already
//! started its turn: it is dropped, never joined to that turn.

use std::time::Duration;

use super::*;
use crate::ws_session::runtime::application::dispatch_live_resume_prompt;
use crate::ws_session::runtime::prompt::resume_admission::{is_superseded, ResumeAdmission};

const CONTINUE: &str = "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9";

impl Fixture {
    /// What the reader reads when it decides the resume.
    async fn admission(&self) -> ResumeAdmission {
        let last_user_message_id = sqlx::query_scalar(
            "SELECT COALESCE(MAX(id), 0) FROM agent_messages
             WHERE session_id = ? AND message_type = 'user_message'",
        )
        .bind(self.db_id)
        .fetch_one(&self.app_state.write_pool)
        .await
        .unwrap();
        ResumeAdmission {
            last_user_message_id,
            forgives_stops_until: None,
        }
    }

    /// Persist the "continue" and send it, as `restart_continuations` does.
    async fn resume(&self, admission: ResumeAdmission) -> Result<(), crate::error::AppError> {
        sqlx::query(
            "INSERT INTO agent_messages
             (session_id, role, content, message_type, message_uuid, delivery_state)
             VALUES (?, 'user', 'continue', 'user_message', ?, 'pending_agent')",
        )
        .bind(self.db_id)
        .bind(CONTINUE)
        .execute(&self.app_state.write_pool)
        .await
        .unwrap();
        let dispatch = dispatch_live_resume_prompt(
            &self.app_state,
            1,
            self.db_id,
            "continue",
            uuid::Uuid::parse_str(CONTINUE).unwrap(),
            admission,
        );
        tokio::time::timeout(Duration::from_secs(5), dispatch)
            .await
            .expect("the resume settles")
            .map(|outcome| outcome.delivery_confirmed())
    }

    async fn next_streamed(&mut self) -> Value {
        tokio::time::timeout(Duration::from_secs(2), self.streamed.recv())
            .await
            .expect("the runtime is handed a prompt")
            .unwrap()
    }
}

#[tokio::test]
async fn a_resume_outran_by_a_typed_prompt_never_joins_its_turn() {
    let mut fixture = fixture(false).await;
    let admission = fixture.admission().await;
    // The typed prompt starts its turn and waits at its checkpoint.
    let checkpoint = fixture
        .app_state
        .active_turns
        .lock_followup_delivery(fixture.db_id)
        .await;
    let typed = fixture.send_held_follow_up().await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while !fixture.app_state.session_status_tx.is_busy(fixture.db_id) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the typed prompt started its turn");

    let resumed = fixture.resume(admission).await;

    assert!(resumed.as_ref().is_err_and(is_superseded), "{resumed:?}");
    drop(checkpoint);
    typed.await.unwrap();
    let handed = fixture.next_streamed().await;
    assert!(handed.to_string().contains("and the docs too"), "{handed}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        fixture.streamed.try_recv().is_err(),
        "the resume never reached the runtime"
    );
}

#[tokio::test]
async fn a_resume_nothing_outran_starts_its_turn() {
    let mut fixture = fixture(false).await;
    let admission = fixture.admission().await;

    let resumed = fixture.resume(admission).await;

    assert!(resumed.is_ok(), "{resumed:?}");
    let handed = fixture.next_streamed().await;
    assert!(handed.to_string().contains("continue"), "{handed}");
}
