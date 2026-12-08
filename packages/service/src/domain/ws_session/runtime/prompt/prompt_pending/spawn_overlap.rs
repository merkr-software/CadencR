//! A first prompt with no warm runtime to adopt: start its runtime idle while
//! the pre-turn checkpoint runs, instead of after it, then hand it the prompt.

use std::future::Future;

use serde_json::Value;
use tracing::warn;

use crate::domain::agents::adapter::{
    AgentRuntimeAdapter, AgentRuntimeSession, RuntimeError, RuntimeSpawnConfig,
};

/// Spawn `content`'s runtime with `checkpoint` taken before the prompt goes
/// in, so before the agent can touch the tree. A new session whose adapter can
/// start idle (`prewarm`) starts during the capture; any other (a resumed
/// session included, which has never started idle) spawns after it, with the
/// prompt.
pub(super) async fn spawn_beside_checkpoint(
    adapter: &dyn AgentRuntimeAdapter,
    content: Value,
    options: RuntimeSpawnConfig,
    checkpoint: impl Future<Output = ()> + Send + 'static,
) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
    let capture = tokio::spawn(checkpoint);
    let idle = match options.resume_session_id {
        None => adapter.prewarm(options.clone()).await,
        Some(_) => None,
    };
    if let Err(error) = capture.await {
        warn!(%error, "the pre-turn checkpoint task failed");
    }
    let mut runtime = match idle {
        None => return adapter.spawn(content, options).await,
        Some(started) => started?,
    };
    match runtime.start_first_prompt(content.clone()).await {
        Ok(()) => Ok(runtime),
        Err(error) => {
            warn!(%error, "the idle runtime refused the first prompt; spawning anew");
            if let Err(error) = runtime.close().await {
                warn!(%error, "closing the refused idle runtime failed");
            }
            adapter.spawn(content, options).await
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use async_trait::async_trait;
    use serde_json::{json, Value};

    use super::spawn_beside_checkpoint;
    use crate::domain::agents::adapter::{
        AgentRuntimeAdapter, AgentRuntimeSession, RuntimeError, RuntimeMessageRx,
        RuntimePermissionMode, RuntimeSpawnConfig,
    };
    use crate::domain::agents::runtime::ProviderCatalogEntry;

    type Log = Arc<Mutex<Vec<String>>>;

    fn note(log: &Log, event: impl Into<String>) {
        log.lock().unwrap().push(event.into());
    }

    struct Runtime {
        log: Log,
        accepts: bool,
    }

    #[async_trait]
    impl AgentRuntimeSession for Runtime {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            tokio::sync::mpsc::channel(1).1
        }
        async fn session_id(&self) -> Option<String> {
            None
        }
        async fn stream_input(&self, content: Value) -> Result<(), RuntimeError> {
            note(&self.log, format!("prompt {content}"));
            if self.accepts {
                Ok(())
            } else {
                Err(RuntimeError::Generic("gone".to_string()))
            }
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn close(&mut self) -> Result<(), RuntimeError> {
            note(&self.log, "close");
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

    /// `idle`: what `prewarm` returns (`None` when it cannot start idle).
    struct Adapter {
        log: Log,
        idle: Option<bool>,
    }

    #[async_trait]
    impl AgentRuntimeAdapter for Adapter {
        fn catalog_entry(&self) -> ProviderCatalogEntry {
            ProviderCatalogEntry::unavailable("test", "Test", "unused")
        }
        async fn spawn(
            &self,
            content: Value,
            _: RuntimeSpawnConfig,
        ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
            note(&self.log, format!("spawn {content}"));
            Ok(Box::new(Runtime {
                log: Arc::clone(&self.log),
                accepts: true,
            }))
        }
        async fn prewarm(
            &self,
            _: RuntimeSpawnConfig,
        ) -> Option<Result<Box<dyn AgentRuntimeSession>, RuntimeError>> {
            let accepts = self.idle?;
            note(&self.log, "start idle");
            Some(Ok(Box::new(Runtime {
                log: Arc::clone(&self.log),
                accepts,
            })))
        }
    }

    async fn run(idle: Option<bool>) -> Vec<String> {
        run_with(idle, RuntimeSpawnConfig::default()).await
    }

    async fn run_with(idle: Option<bool>, options: RuntimeSpawnConfig) -> Vec<String> {
        let log = Log::default();
        let adapter = Adapter {
            log: Arc::clone(&log),
            idle,
        };
        let checkpoint = {
            let log = Arc::clone(&log);
            async move {
                tokio::time::sleep(Duration::from_millis(30)).await;
                note(&log, "checkpoint");
            }
        };
        spawn_beside_checkpoint(&adapter, json!("hi"), options, checkpoint)
            .await
            .unwrap();
        let events = log.lock().unwrap().clone();
        events
    }

    #[tokio::test]
    async fn the_idle_start_overlaps_the_checkpoint_and_the_prompt_waits_for_it() {
        assert_eq!(
            run(Some(true)).await,
            ["start idle", "checkpoint", "prompt \"hi\""]
        );
    }

    #[tokio::test]
    async fn without_an_idle_start_the_checkpoint_comes_first() {
        assert_eq!(run(None).await, ["checkpoint", "spawn \"hi\""]);
    }

    #[tokio::test]
    async fn a_resumed_session_never_starts_idle() {
        let options = RuntimeSpawnConfig {
            resume_session_id: Some("ses_1".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        assert_eq!(
            run_with(Some(true), options).await,
            ["checkpoint", "spawn \"hi\""]
        );
    }

    #[tokio::test]
    async fn a_refused_prompt_respawns_after_the_one_checkpoint() {
        assert_eq!(
            run(Some(false)).await,
            [
                "start idle",
                "checkpoint",
                "prompt \"hi\"",
                "close",
                "spawn \"hi\""
            ]
        );
    }
}
