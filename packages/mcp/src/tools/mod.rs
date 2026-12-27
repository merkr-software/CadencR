// `project`, `project_providers` and `workspace` are public for the tests of
// `packages/service/tests/` alone; the service itself takes `browser_bridge_config`.
pub(crate) mod browser;
pub(crate) mod browser_bridge;
pub mod browser_bridge_config;
pub(crate) mod browser_bridge_scope;
pub(crate) mod helpers;
mod message_search;
mod messages;
pub mod project;
mod project_compare;
pub(crate) mod project_control;
mod project_list;
pub mod project_providers;
mod project_schedules;
mod project_search;
mod project_status;
mod project_tail;
mod project_worktree;
mod session_graph;
mod session_outcomes;
pub mod workspace;
mod workspace_activity;
mod workspace_args;
mod workspace_conversations;
mod workspace_projects;

// No server exposes these two: agents read conversations through the tools of
// `project` and `workspace`.
mod list_conversations;
mod read_conversation;
