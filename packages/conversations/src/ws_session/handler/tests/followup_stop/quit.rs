//! The app quits while the runtime is still taking a follow-up in.

use std::time::Duration;

use super::*;
use crate::ws_session::runtime::desktop_quit::close_runtime;

/// Holds the prompt until it is terminated, then fails it with `failure`.
struct CutOffSession {
    prompted: Arc<tokio::sync::Notify>,
    terminated: tokio::sync::Notify,
    failure: fn() -> RuntimeError,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for CutOffSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }
    async fn session_id(&self) -> Option<String> {
        Some("runtime-session".into())
    }
    async fn stream_input(&self, _: Value) -> Result<(), RuntimeError> {
        self.prompted.notify_one();
        self.terminated.notified().await;
        Err((self.failure)())
    }
    async fn terminate_unresponsive_stop(&self, _: String) -> bool {
        self.terminated.notify_one();
        true
    }
    async fn interrupt(&self) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn close(&mut self) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_model(&self, _: &str) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_permission_mode(&self, _: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Ok(())
    }
    fn pid(&self) -> Option<u32> {
        None
    }
}

/// The errors the conversation holds after the quit closed its runtime.
async fn errors_after_quit(failure: fn() -> RuntimeError) -> Vec<String> {
    let fixture = fixture(false).await;
    let prompted = Arc::new(tokio::sync::Notify::new());
    let runtime: RuntimeSessionHandle = Arc::new(RwLock::new(Box::new(CutOffSession {
        prompted: prompted.clone(),
        terminated: tokio::sync::Notify::new(),
        failure,
    })));
    let released = Arc::downgrade(&runtime);
    {
        let mut handles = fixture.sessions.lock().await;
        let QueryState::Active { query, .. } = &mut handles.get_mut(&fixture.db_id).unwrap().state
        else {
            panic!("fixture must own a live runtime");
        };
        *query = runtime;
    }
    let dispatch = fixture.send_follow_up(true).await;
    let wait = Duration::from_secs(3);
    tokio::time::timeout(wait, prompted.notified())
        .await
        .expect("the runtime is handed the prompt");

    close_runtime(&fixture.app_state, fixture.db_id)
        .await
        .unwrap();
    dispatch.await.unwrap();
    // The dispatch holds the runtime until it has reported the failure.
    tokio::time::timeout(wait, async {
        while released.strong_count() > 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the dispatch settles");

    assert_eq!(fixture.dispatch_status().await, "error");
    sqlx::query_scalar(
        "SELECT content FROM agent_messages WHERE session_id = ? AND message_type = 'error'",
    )
    .bind(fixture.db_id)
    .fetch_all(&fixture.app_state.write_pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_follow_up_the_quit_cut_off_leaves_no_error() {
    let errors = errors_after_quit(|| RuntimeError::connection_lost("stdout closed")).await;
    assert_eq!(errors, Vec::<String>::new());
}

#[tokio::test]
async fn a_follow_up_the_provider_failed_during_a_quit_keeps_its_error() {
    let errors = errors_after_quit(|| RuntimeError::new("Server overloaded")).await;
    assert_eq!(errors, ["Server overloaded"]);
}
