//! Wire shapes of what a conversation's agents drew or asked in it.

use serde::Serialize;
use utoipa::ToSchema;

/// One thing the conversation shows besides text: a visual, an interactive
/// widget or a question. `message_id` is the `agent_messages.id` it hangs from,
/// which the transcript can scroll to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConversationObject {
    /// A versioned visual (`project_visual_create`), at its latest version.
    Visual {
        visual_id: i64,
        version: i64,
        title: String,
        /// The call that made its latest version; none when no saved call
        /// names it (a provider that kept no result, a rewound message).
        message_id: Option<i64>,
        created_at: String,
        updated_at: String,
    },
    /// A visual written in a reply (a `cadencr-html` fence), which has no
    /// version nor title of its own.
    Drawing {
        message_id: i64,
        /// The fence's HTML.
        source: String,
        created_at: String,
    },
    /// An interactive UI written in a reply (a `cadencr-ui` fence). Whether it
    /// was answered is in `answers`.
    Widget {
        message_id: i64,
        /// The fence's body: its hash names the widget in its answers.
        source: String,
        created_at: String,
    },
    /// A question the agent waited on (`project_ask_ui`).
    Ask {
        /// None while the call that raised it is not saved yet.
        message_id: Option<i64>,
        title: Option<String>,
        status: AskStatus,
        /// The submit button pressed, when the widget had several.
        button: Option<String>,
        created_at: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AskStatus {
    /// The agent waits on it now.
    Waiting,
    Submitted,
    /// The user dismissed it, or wrote to the agent instead.
    Dismissed,
    /// The agent's turn ended first.
    Interrupted,
    TimedOut,
    /// The agent's question was refused before it was shown.
    Failed,
}

/// A widget's answer as the conversation stores it: the client reads which
/// widget it names, as it does for the transcript.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct WidgetAnswer {
    /// The `<cadencr-ui-submit>` envelope.
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct ConversationObjects {
    /// Oldest first.
    pub objects: Vec<ConversationObject>,
    /// Oldest first: a widget's last answer is the one it locks on.
    pub answers: Vec<WidgetAnswer>,
}

impl ConversationObject {
    pub(super) fn created_at(&self) -> &str {
        match self {
            Self::Visual { created_at, .. }
            | Self::Drawing { created_at, .. }
            | Self::Widget { created_at, .. }
            | Self::Ask { created_at, .. } => created_at,
        }
    }
}
