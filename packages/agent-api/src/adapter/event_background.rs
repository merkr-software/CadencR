//! Work that outlives a turn: background agents and tasks, the notices of
//! settled work a turn takes in, and agent-scheduled wake-ups.

use super::event_types::{
    BackgroundAgentSignal, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, ScheduledWakeup,
};

impl RuntimeEvent {
    /// Attach a [`BackgroundAgentSignal`] to this event. Used by adapters that
    /// report work continuing across turns so the shared
    /// stream reader can track which agents are still alive.
    pub fn with_background_agent(mut self, signal: Option<BackgroundAgentSignal>) -> Self {
        self.background_agent = signal;
        self
    }

    pub fn background_agent_signal(&self) -> Option<&BackgroundAgentSignal> {
        self.background_agent.as_ref()
    }

    /// Attach a snapshot of how many background tasks the runtime still runs.
    /// Used by adapters whose provider reports them.
    pub fn with_background_task_count(mut self, live: Option<usize>) -> Self {
        self.background_tasks = live;
        self
    }

    /// A standalone snapshot of the runtime's background tasks, with no
    /// transcript block of its own.
    pub fn background_work_signal(live: usize) -> Self {
        Self::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other)
            .with_background_task_count(Some(live))
    }

    pub fn background_task_count(&self) -> Option<usize> {
        self.background_tasks
    }

    /// Name the live tasks of the snapshot this event carries.
    pub fn with_background_task_labels(mut self, labels: Vec<String>) -> Self {
        self.background_task_labels = labels;
        self
    }

    /// What the snapshot calls the live tasks it names, in its order.
    pub fn background_task_labels(&self) -> &[String] {
        &self.background_task_labels
    }

    /// The running turn took in `notices` notices that background work
    /// settled, with no transcript block of its own.
    pub fn background_notice_signal(notices: usize) -> Self {
        let mut event = Self::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other);
        event.background_notices_taken = notices;
        event
    }

    /// How many notices of settled background work the running turn took
    /// in: the runtime opens no turn of its own to deliver those.
    pub fn background_notices_taken(&self) -> usize {
        self.background_notices_taken
    }

    /// Attach an agent-scheduled wake-up. Used by adapters whose runtime can
    /// re-invoke the agent on a timer (today only Claude Code).
    pub fn with_scheduled_wakeup(mut self, wakeup: Option<ScheduledWakeup>) -> Self {
        self.scheduled_wakeup = wakeup;
        self
    }

    pub fn scheduled_wakeup(&self) -> Option<&ScheduledWakeup> {
        self.scheduled_wakeup.as_ref()
    }
}
