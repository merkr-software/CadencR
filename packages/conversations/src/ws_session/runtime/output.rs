//! Optional transport recipient for application work that can run headlessly.
use crate::shared::discard::IgnoreClosed;
use axum::extract::ws::Message;
use tokio::sync::mpsc::{error::SendError, UnboundedSender};

pub trait OutputTarget: Send + Sync {
    fn recipient(&self) -> Option<&UnboundedSender<Message>>;

    fn send(&self, message: Message) -> Result<(), SendError<Message>> {
        match self.recipient() {
            Some(sender) => sender.send(message),
            None => Ok(()),
        }
    }

    /// `agent_message_id` is the transcript row holding the error, if any.
    fn report_error(
        &self,
        code: &'static str,
        message: &str,
        correlation_id: &str,
        agent_message_id: Option<i64>,
    ) {
        use crate::ws_session::protocol::{SessionErrorPayload, WsSessionEvent};
        let envelope = WsSessionEvent::Error(SessionErrorPayload {
            code: code.into(),
            message: message.into(),
            agent_message_id,
            ..Default::default()
        })
        .reply_to(correlation_id)
        .expect("command error should serialize");
        self.send(Message::Text(String::from(envelope).into()))
            .ignore_closed();
    }
    fn report_warning(&self, code: &'static str, message: &str, correlation_id: &str) {
        use crate::ws_session::protocol::{SessionWarningPayload, WsSessionEvent};
        let envelope = WsSessionEvent::Warning(SessionWarningPayload {
            code: code.into(),
            message: message.into(),
            auto_name_reason: None,
        })
        .reply_to(correlation_id)
        .expect("command warning should serialize");
        self.send(Message::Text(String::from(envelope).into()))
            .ignore_closed();
    }
}

impl OutputTarget for UnboundedSender<Message> {
    fn recipient(&self) -> Option<&UnboundedSender<Message>> {
        Some(self)
    }
}

#[derive(Clone, Default)]
pub struct SessionOutput {
    recipient: Option<UnboundedSender<Message>>,
    warnings: std::sync::Arc<std::sync::Mutex<Vec<CommandError>>>,
}

impl SessionOutput {
    pub fn headless() -> Self {
        Self::default()
    }

    pub(crate) fn take_warnings(&self) -> Vec<CommandError> {
        std::mem::take(
            &mut *self
                .warnings
                .lock()
                .unwrap_or_else(|error| error.into_inner()),
        )
    }
}

impl From<UnboundedSender<Message>> for SessionOutput {
    fn from(sender: UnboundedSender<Message>) -> Self {
        Self {
            recipient: Some(sender),
            ..Default::default()
        }
    }
}

impl OutputTarget for SessionOutput {
    fn recipient(&self) -> Option<&UnboundedSender<Message>> {
        self.recipient.as_ref()
    }

    fn report_error(
        &self,
        code: &'static str,
        message: &str,
        correlation_id: &str,
        agent_message_id: Option<i64>,
    ) {
        if let Some(recipient) = &self.recipient {
            recipient.report_error(code, message, correlation_id, agent_message_id);
        } else {
            self.warnings
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .push(CommandError::new(code, message));
        }
    }
    fn report_warning(&self, code: &'static str, message: &str, correlation_id: &str) {
        if let Some(recipient) = &self.recipient {
            recipient.report_warning(code, message, correlation_id);
        } else {
            self.warnings
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .push(CommandError::new(code, message));
        }
    }
}

/// A command can notify its transport when the provider has accepted it,
/// before subsequent persistence warnings are collected.
pub struct CommandOutput {
    pub recipient: SessionOutput,
    pub correlation_id: String,
}

impl CommandOutput {
    pub fn permission_accepted(&self) {
        let Some(recipient) = self.recipient.recipient() else {
            return;
        };
        use crate::ws_session::protocol::{SessionAcknowledgedPayload, WsSessionEvent};
        let envelope = WsSessionEvent::Acknowledged(SessionAcknowledgedPayload {
            action: "permission.respond".into(),
        })
        .reply_to(&self.correlation_id)
        .expect("permission acknowledgement should serialize");
        recipient
            .send(Message::Text(String::from(envelope).into()))
            .ignore_closed();
    }
}

#[derive(Debug)]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
}

impl CommandError {
    pub(crate) fn new(code: &'static str, message: impl ToString) -> Self {
        Self {
            code,
            message: message.to_string(),
        }
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}
