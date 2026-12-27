/// A provider history entry translated for the importing host.
#[derive(Debug, Clone, PartialEq)]
pub struct ImportedMessage {
    pub role: String,
    pub content: String,
    pub message_type: String,
    pub tool_name: Option<String>,
    pub tool_use_id: Option<String>,
    pub model: Option<String>,
    pub created_at: Option<String>,
}
