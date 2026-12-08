//! Reads Antigravity's on-disk journals (sub-agent transcripts, prompt
//! receipts) off the async runtime, and only while there is something to read.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::Value;
use tokio::time::Instant;

use super::FrameMapper;
use crate::events::{ObservedUserInput, ReceiptTracker, SubagentTracker};

pub(super) const JOURNAL_POLL_INTERVAL: Duration = Duration::from_millis(250);
const JOURNAL_IDLE_INTERVAL: Duration = Duration::from_secs(4);

pub(super) struct JournalTracker {
    subagents: SubagentTracker,
    receipts: ReceiptTracker,
}

impl JournalTracker {
    pub(super) fn new(brain: Option<PathBuf>) -> Self {
        Self {
            subagents: SubagentTracker::with_brain(brain.clone()),
            receipts: ReceiptTracker::with_brain(brain),
        }
    }
}

pub(super) struct JournalPollOutput {
    polled_subagents: bool,
    frames: Vec<Value>,
    user_inputs: Vec<ObservedUserInput>,
}

pub(super) struct JournalPoller {
    tracker: Option<JournalTracker>,
    pub(super) reading: Option<tokio::task::JoinHandle<(JournalTracker, JournalPollOutput)>>,
    pub(super) queued: VecDeque<Value>,
    subagent_delay: Duration,
    next_subagent_poll: Instant,
}

impl JournalPoller {
    pub(super) fn new(tracker: JournalTracker) -> Self {
        Self {
            tracker: Some(tracker),
            reading: None,
            queued: VecDeque::new(),
            subagent_delay: JOURNAL_POLL_INTERVAL,
            next_subagent_poll: Instant::now(),
        }
    }

    /// Whether a tick could start a read: sub-agent operations queued or
    /// tracked, or prompt receipts watched. A read in flight wakes the relay
    /// itself when it finishes.
    pub(super) fn wants_tick(&self, state: &RefCell<FrameMapper>) -> bool {
        let Some(tracker) = self.tracker.as_ref() else {
            return false;
        };
        !tracker.subagents.is_idle()
            || tracker.receipts.is_watching()
            || state.borrow().events.has_journal_operations()
    }

    pub(super) fn start(&mut self, state: &RefCell<FrameMapper>) {
        let Some(current) = self.tracker.as_mut() else {
            return;
        };
        let (subagent_ops, receipt_ops) = {
            let mut state = state.borrow_mut();
            (
                state.events.take_subagent_operations(),
                state.events.take_receipt_operations(),
            )
        };
        current.receipts.apply_operations(receipt_ops);
        let poll_subagents = !subagent_ops.is_empty()
            || (!current.subagents.is_idle()
                && self.queued.is_empty()
                && Instant::now() >= self.next_subagent_poll);
        let poll_receipts = current.receipts.is_watching();
        if !poll_subagents && !poll_receipts {
            return;
        }
        let mut current = self.tracker.take().expect("tracker present");
        self.reading = Some(tokio::task::spawn_blocking(move || {
            let frames = if poll_subagents {
                current.subagents.poll(subagent_ops)
            } else {
                Vec::new()
            };
            let user_inputs = if poll_receipts {
                current.receipts.poll_watched()
            } else {
                Vec::new()
            };
            (
                current,
                JournalPollOutput {
                    polled_subagents: poll_subagents,
                    frames,
                    user_inputs,
                },
            )
        }));
    }

    pub(super) fn finish(
        &mut self,
        state: &RefCell<FrameMapper>,
        mut finished: JournalTracker,
        output: JournalPollOutput,
    ) -> Vec<Value> {
        let mut receipt_frames = Vec::new();
        {
            let mut state = state.borrow_mut();
            for (session, carrier) in finished.subagents.unobserved.drain(..) {
                state.events.forget_child(&session, &carrier);
            }
            for input in output.user_inputs {
                if let Some(frame) = state.events.observe_user_input(input) {
                    receipt_frames.push(frame);
                }
            }
            finished
                .receipts
                .apply_operations(state.events.take_receipt_operations());
        }
        if output.polled_subagents {
            self.subagent_delay =
                if output.frames.is_empty() && !finished.subagents.has_pending_work() {
                    (self.subagent_delay * 2).min(JOURNAL_IDLE_INTERVAL)
                } else {
                    JOURNAL_POLL_INTERVAL
                };
            self.next_subagent_poll = Instant::now() + self.subagent_delay;
            self.queued.extend(output.frames);
        }
        self.reading = None;
        self.tracker = Some(finished);
        receipt_frames
    }
}
