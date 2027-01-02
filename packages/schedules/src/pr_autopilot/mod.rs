//! An agent looks after its conversation's pull request until it is ready to
//! merge: it repairs the checks when they turn red, and the user is told when
//! the merge is theirs to make. Off until the user turns it on.
//!
//! - [`decide`]: the state machine, pure.
//! - [`engine`]: looks at every followed pull request, and takes the one step
//!   each calls for.
//! - [`sight`], [`forge`], [`memory`]: what a look sees, and what it remembers.
//! - [`launch`], [`brief`]: the message to the agent.
//! - [`store`]: what survives a restart.
//!
//! What it answers is an attempt's `cause`. Red checks are the only one so
//! far; a review comment or a conflict would be others, with their own brief,
//! under the same limit and the same rules.

mod brief;
mod decide;
mod engine;
mod forge;
mod launch;
mod memory;
pub mod models;
mod publish;
pub mod routes;
mod sight;
mod store;

use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};

use tokio::sync::{broadcast, Notify};

use crate::shared::discard::IgnoreClosed;
pub use engine::spawn;
use models::{PrAutopilotEvent, PrAutopilotNotice};

/// The engine as the rest of the service reaches it.
pub struct PrAutopilots {
    changes: broadcast::Sender<PrAutopilotEvent>,
    /// Look now rather than at the next tick.
    wake: Notify,
    /// Conversations followed, as of the last look.
    followed: Mutex<HashSet<i64>>,
    /// Messages this process is sending, by uuid.
    sending: Arc<Mutex<HashSet<String>>>,
    /// Stands for the agents: tests start none.
    #[cfg(test)]
    outbox: test_support::Outbox,
    /// Stands for the forge.
    #[cfg(test)]
    forge: test_support::Forge,
}

impl Default for PrAutopilots {
    fn default() -> Self {
        Self {
            changes: broadcast::channel(64).0,
            wake: Notify::new(),
            followed: Mutex::default(),
            sending: Arc::default(),
            #[cfg(test)]
            outbox: test_support::Outbox::default(),
            #[cfg(test)]
            forge: test_support::Forge::default(),
        }
    }
}

impl PrAutopilots {
    pub fn subscribe(&self) -> broadcast::Receiver<PrAutopilotEvent> {
        self.changes.subscribe()
    }

    fn announce(&self, feature_id: i64, pr_number: i64, notice: Option<PrAutopilotNotice>) {
        self.changes
            .send(PrAutopilotEvent {
                feature_id,
                pr_number,
                notice,
            })
            .ignore_closed();
    }

    fn follow_only(&self, followed: impl Iterator<Item = i64>) {
        *locked(&self.followed) = followed.collect();
    }

    fn follows(&self, feature_id: i64) -> bool {
        locked(&self.followed).contains(&feature_id)
    }

    fn is_sending(&self, message_uuid: &str) -> bool {
        locked(&self.sending).contains(message_uuid)
    }

    fn sending(&self, message_uuid: &str) -> Sending {
        locked(&self.sending).insert(message_uuid.to_string());
        Sending {
            message_uuid: message_uuid.to_string(),
            all: self.sending.clone(),
        }
    }
}

/// Held while a message goes out, whatever becomes of the task sending it.
struct Sending {
    message_uuid: String,
    all: Arc<Mutex<HashSet<String>>>,
}

impl Drop for Sending {
    fn drop(&mut self) {
        locked(&self.all).remove(&self.message_uuid);
    }
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod test_support;
