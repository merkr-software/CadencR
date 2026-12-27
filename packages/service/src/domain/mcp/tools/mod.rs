pub mod browser;
pub mod browser_bridge;
pub mod browser_bridge_config;
pub mod browser_bridge_scope;
pub mod helpers;
mod message_search;
pub mod messages;
pub mod project;
pub mod project_compare;
pub mod project_control;
pub mod project_list;
pub mod project_providers;
pub mod project_schedules;
pub mod project_search;
pub mod project_status;
pub mod project_tail;
pub mod project_worktree;
pub mod session_graph;
mod session_outcomes;
pub mod workspace;
pub mod workspace_activity;
mod workspace_args;
mod workspace_conversations;
pub mod workspace_projects;

// Reserved for the future `cadencr-workspace` MCP server. These conversation
// tools are intentionally disabled in `cadencr-browser` until that server
// exists.
pub mod list_conversations;
pub mod read_conversation;
