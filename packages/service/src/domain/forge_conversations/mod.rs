//! Conversations about an issue or a pull request, and what an agent found
//! while reviewing one.
//!
//! The page that lists issues and pull requests (`docs/CUSTOM_TABS.md` §11)
//! shows who is on what and opens the conversation. An agent reports its
//! review with the `project_report_review_findings` MCP tool: nothing goes to
//! the forge, the user takes each finding into their own review or dismisses
//! it.

mod model;
pub mod routes;
mod store;

pub(crate) use model::{check_findings, check_head, MAX_FINDINGS, MAX_REPORT_CHARS};
pub use model::{
    ConversationActivity, Finding, FindingSeverity, FindingStatus, ForgeConversation,
    ForgeConversationLink, NewFinding, Purpose, SubjectKind,
};
pub(crate) use store::{conversations, findings, report_review, set_finding_status};
