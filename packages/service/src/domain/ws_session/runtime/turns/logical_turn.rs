//! Generations and one-shot interruption markers for one live registry entry.

use std::sync::Weak;

use crate::domain::agents::adapter::RuntimeSessionWeakHandle;

/// One entry in the active-turn registry. Runtime identity is weak: a late
/// terminal event can settle its own Stop without retaining a process.
pub(super) struct LogicalTurn {
    generation: u64,
    /// One Stop per pending generation. Results from the same runtime arrive
    /// in stream order, even when two Stops preceded the first result.
    interruptions: Vec<InterruptedTurn>,
    ended: bool,
    /// A gate closed with "Reject & Stop" lets the next queued prompt run.
    queue_after_stop: bool,
}

struct InterruptedTurn {
    generation: u64,
    runtime: RuntimeSessionWeakHandle,
}

impl LogicalTurn {
    pub(super) fn first() -> Self {
        Self {
            generation: 1,
            interruptions: Vec::new(),
            ended: false,
            queue_after_stop: false,
        }
    }

    pub(super) fn generation(&self) -> u64 {
        self.generation
    }

    pub(super) fn ended(&self) -> bool {
        self.ended
    }

    pub(super) fn advance(&mut self) {
        // Carry Stops that the old reader still has to answer. A Stop of an
        // already ended turn would only swallow the next result.
        if self.ended {
            self.interruptions.clear();
        }
        self.generation = self.generation.saturating_add(1);
        self.ended = false;
        self.queue_after_stop = false;
    }

    pub(super) fn end(&mut self) {
        self.ended = true;
        self.interruptions
            .retain(|mark| mark.generation != self.generation);
    }

    pub(super) fn resume(&mut self) {
        self.ended = false;
    }

    pub(super) fn request_interruption(&mut self, runtime: RuntimeSessionWeakHandle) -> u64 {
        self.interruptions
            .retain(|mark| mark.generation != self.generation && mark.runtime.strong_count() > 0);
        self.interruptions.push(InterruptedTurn {
            generation: self.generation,
            runtime,
        });
        self.generation
    }

    pub(super) fn take_interruption(&mut self, runtime: &RuntimeSessionWeakHandle) -> Option<u64> {
        let index = self
            .interruptions
            .iter()
            .position(|mark| Weak::ptr_eq(&mark.runtime, runtime))?;
        Some(self.interruptions.remove(index).generation)
    }

    pub(super) fn finish_interruptions(
        &mut self,
        runtime: &RuntimeSessionWeakHandle,
    ) -> Option<u64> {
        let mut last = None;
        self.interruptions.retain(|mark| {
            let matches = Weak::ptr_eq(&mark.runtime, runtime);
            if matches {
                last = Some(mark.generation);
            }
            !matches
        });
        last
    }

    pub(super) fn clear_interruption(
        &mut self,
        generation: u64,
        runtime: &RuntimeSessionWeakHandle,
    ) -> bool {
        let before = self.interruptions.len();
        self.interruptions
            .retain(|mark| mark.generation != generation || !Weak::ptr_eq(&mark.runtime, runtime));
        self.interruptions.len() != before
    }

    pub(super) fn queue_after_stop(&mut self, generation: u64) {
        if self.generation == generation {
            self.queue_after_stop = true;
        }
    }

    pub(super) fn take_queue_after_stop(&mut self, generation: u64) -> bool {
        self.generation == generation && std::mem::take(&mut self.queue_after_stop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::{DummySession, RuntimeSessionHandle};
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn runtime() -> RuntimeSessionHandle {
        Arc::new(RwLock::new(Box::new(DummySession)))
    }

    #[test]
    fn closing_a_replaced_reader_leaves_the_new_stop_and_its_queue_untouched() {
        let old = runtime();
        let new = runtime();
        let mut turn = LogicalTurn::first();
        let first = turn.request_interruption(Arc::downgrade(&old));
        turn.queue_after_stop(first);
        turn.advance();
        assert!(!turn.take_queue_after_stop(first));
        let current = turn.request_interruption(Arc::downgrade(&new));
        assert!(!turn.take_queue_after_stop(current));
        turn.queue_after_stop(current);
        assert_eq!(
            turn.finish_interruptions(&Arc::downgrade(&old)),
            Some(first)
        );
        assert_eq!(turn.finish_interruptions(&Arc::downgrade(&old)), None);
        assert!(!turn.take_queue_after_stop(first));
        assert_eq!(turn.take_interruption(&Arc::downgrade(&new)), Some(current));
        assert!(turn.take_queue_after_stop(current));
        assert!(!turn.take_queue_after_stop(current));
    }
}
