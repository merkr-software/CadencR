//! What one installation's history source already told the host.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use crate::adapter::{RuntimeError, SavedConversation};

/// Per-installation, process-lifetime memory. Shared with the connector
/// updater: another build may answer differently.
#[derive(Debug, Default)]
pub struct ConversationSupport {
    probed: tokio::sync::Mutex<Probed>,
    /// The last listing, by session id: `conversations read` prints messages
    /// only, and a batch import must not list again before each of them.
    listed: Mutex<HashMap<String, SavedConversation>>,
}

#[derive(Debug, Default)]
struct Probed {
    supported: Option<bool>,
    failure: Option<(Instant, String)>,
}

impl ConversationSupport {
    /// The known answer, else the one of `probe`. An answer is kept; a failure
    /// only answers the callers that were already waiting, so that asking
    /// again tries again.
    pub(super) async fn get_or_probe<F>(
        &self,
        probe: impl FnOnce() -> F,
    ) -> Result<bool, RuntimeError>
    where
        F: Future<Output = Result<bool, RuntimeError>>,
    {
        let asked = Instant::now();
        let mut probed = self.probed.lock().await;
        if let Some(supported) = probed.supported {
            return Ok(supported);
        }
        if let Some((failed, error)) = &probed.failure {
            if *failed >= asked {
                return Err(RuntimeError::new(error));
            }
        }
        match probe().await {
            Ok(supported) => {
                probed.supported = Some(supported);
                Ok(supported)
            }
            Err(error) => {
                probed.failure = Some((Instant::now(), error.to_string()));
                Err(error)
            }
        }
    }

    pub(super) fn remember(&self, listed: &[SavedConversation]) {
        let rows = listed.iter().map(|it| (it.session_id.clone(), it.clone()));
        *self.listed.lock().unwrap_or_else(PoisonError::into_inner) = rows.collect();
    }

    pub(super) fn listed(&self, session_id: &str) -> Option<SavedConversation> {
        self.listed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(session_id)
            .cloned()
    }

    /// Forget everything, e.g. after the connector updated itself.
    pub async fn invalidate(&self) {
        *self.probed.lock().await = Probed::default();
        self.remember(&[]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    #[tokio::test]
    async fn an_answer_is_kept_and_a_failure_only_answers_who_waited() {
        let support = ConversationSupport::default();
        let runs = AtomicUsize::new(0);
        let ask = |answer: Result<bool, RuntimeError>| {
            let runs = &runs;
            support.get_or_probe(move || async move {
                runs.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(20)).await;
                answer
            })
        };
        let failed = || Err(RuntimeError::new("no answer"));
        let (one, two) = tokio::join!(ask(failed()), ask(failed()));
        assert!(one.is_err() && two.is_err());
        assert_eq!(runs.load(Ordering::SeqCst), 1);

        assert!(!ask(Ok(false)).await.unwrap());
        assert!(!ask(Ok(true)).await.unwrap());
        assert_eq!(runs.load(Ordering::SeqCst), 2);

        support.invalidate().await;
        assert!(ask(Ok(true)).await.unwrap());
        assert_eq!(runs.load(Ordering::SeqCst), 3);
    }
}
