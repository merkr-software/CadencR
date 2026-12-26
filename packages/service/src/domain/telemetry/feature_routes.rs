//! Which HTTP routes and WebSocket commands mean "this feature was used".
//! One table rather than a call in each handler: it reads as the list of what
//! is counted, and nothing of a request but its method and route is looked at.
//!
//! A route the app also calls on its own (drafts, layout state, a new project's
//! color, the empty conversation a launch elsewhere replaces…) must stay out: it
//! would count an unused feature. The interface reports those uses instead.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

use axum::extract::{MatchedPath, Request};
use axum::http::Method;
use axum::middleware::Next;
use axum::response::Response;
use serde::de::IgnoredAny;
use serde::Deserialize;

use super::features::{FeatureSource, TrackedFeature as F};
use crate::domain::agents::orchestration_skills::invoked_skill;
use crate::domain::mesh::node_tokens::NodeAuth;
use crate::domain::plugin_tabs::principal::PluginPrincipal;
use crate::domain::ws_session::handler::session_prompt::parse_user_shell_command;
use crate::domain::ws_session::protocol::{
    canonical_session_command_action, PromptSource, WsEnvelope, WsSessionCommandAction as Command,
};
use crate::shared::security::RemoteContext;

const MCP_PREFIX: &str = "/internal/mcp/";

#[rustfmt::skip]
const ROUTES: &[(Method, &str, F)] = &[
    (Method::POST, "/api/projects/clone", F::ProjectClone),
    (Method::POST, "/api/projects/{id}/imports/claude-code", F::ConversationImport),
    (Method::POST, "/api/projects/{id}/imports/{provider}", F::ConversationImport),
    (Method::POST, "/api/projects/{id}/archive-sessions", F::ConversationBulkArchive),
    (Method::POST, "/api/features/{id}/archive", F::ConversationArchive),
    (Method::PUT, "/api/features/{id}/pin", F::ConversationPin),
    (Method::PUT, "/api/features/{id}/label", F::ConversationLabel),
    (Method::PUT, "/api/features/{id}/title", F::ConversationRename),
    (Method::POST, "/api/features/{id}/auto-name", F::ConversationAutoName),
    (Method::POST, "/api/features/{id}/branches/link", F::ConversationBranchLink),
    (Method::POST, "/api/features/{id}/respond-gate", F::GateQuickReply),
    (Method::POST, "/api/features/{feature_id}/ui-asks/{request_id}", F::UiWidgetAnswer),
    (Method::POST, "/api/sessions/{session_id}/side-question", F::SideQuestion),
    (Method::POST, "/api/sessions/{session_id}/prompt-queue", F::PromptQueue),
    (Method::POST, "/api/git/commit", F::GitCommit),
    (Method::POST, "/api/git/push", F::GitPush),
    (Method::POST, "/api/git/merge", F::GitMerge),
    (Method::POST, "/api/git/checkout", F::GitCheckout),
    (Method::DELETE, "/api/git/branch", F::GitBranchDelete),
    (Method::POST, "/api/git/index/stage", F::GitStage),
    (Method::POST, "/api/git/index/reset", F::GitStage),
    (Method::POST, "/api/git/stashes/push", F::GitStash),
    (Method::POST, "/api/git/stashes/pop", F::GitStash),
    (Method::POST, "/api/git/stashes/apply", F::GitStash),
    (Method::POST, "/api/git/stashes/drop", F::GitStash),
    (Method::POST, "/api/git/update-branch", F::GitUpdateBranch),
    (Method::PATCH, "/api/features/{id}/target-branch", F::GitTargetBranch),
    (Method::POST, "/api/git/pr/merge", F::GitPrMerge),
    (Method::PUT, "/api/git/forge/token", F::GitForgeToken),
    (Method::POST, "/api/features/{feature_id}/diff-comments", F::DiffComment),
    (Method::PUT, "/api/features/{feature_id}/diff-comments/sent", F::DiffCommentSend),
    (Method::POST, "/api/features/{feature_id}/diff-viewed", F::DiffViewed),
    (Method::POST, "/api/editor/write", F::EditorSave),
    (Method::POST, "/api/editor/format", F::EditorFormat),
    (Method::POST, "/api/editor/create-file", F::EditorFileManage),
    (Method::POST, "/api/editor/create-folder", F::EditorFileManage),
    (Method::POST, "/api/editor/move", F::EditorFileManage),
    (Method::PATCH, "/api/editor/rename", F::EditorFileManage),
    (Method::DELETE, "/api/editor/trash", F::EditorFileManage),
    (Method::GET, "/api/editor/content-search", F::EditorContentSearch),
    (Method::POST, "/api/lsp/install", F::LanguageServerInstall),
    (Method::POST, "/api/neovim/start", F::NeovimEditor),
    (Method::POST, "/api/feature-layouts", F::LayoutSave),
    (Method::POST, "/api/custom-actions", F::CustomActionCreate),
    (Method::POST, "/api/custom-actions/{id}/run", F::CustomActionRun),
    (Method::POST, "/api/schedules", F::ScheduleCreate),
    (Method::POST, "/api/schedules/{id}/run", F::ScheduleRunNow),
    (Method::POST, "/api/marketplace/tabs", F::CustomTabInstall),
    (Method::POST, "/api/plugin-tabs/authoring", F::CustomTabAuthor),
    (Method::POST, "/api/plugin-bundles", F::CustomTabAuthor),
    (Method::POST, "/api/themes/managed", F::ThemeInstall),
    (Method::POST, "/api/themes", F::ThemeCreate),
    (Method::POST, "/api/themes/managed/{id}/duplicate", F::ThemeCreate),
    (Method::POST, "/api/agents/managed-providers", F::ProviderInstall),
    (Method::POST, "/api/agents/installed-providers", F::ProviderInstall),
    (Method::POST, "/api/agents/provider-workspaces", F::ProviderAuthor),
    (Method::POST, "/api/agents/provider-updates/{provider_id}/update", F::ProviderCliUpdate),
    (Method::PUT, "/api/claude-code/profiles/{name}", F::ProviderProfileSave),
    (Method::POST, "/api/codex/profiles", F::ProviderProfileSave),
    (Method::PUT, "/api/codex/profiles/{id}", F::ProviderProfileSave),
    (Method::PUT, "/api/claude-code/custom-models/{model_id}", F::CustomModelSave),
    (Method::POST, "/api/agent-extensions/mcp/install", F::McpServerInstall),
    (Method::POST, "/api/agent-extensions/skills/install", F::SkillInstall),
    (Method::POST, "/api/projects/{id}/publication-registry", F::PluginPublish),
    (Method::POST, "/api/projects/{id}/publication-release", F::PluginPublish),
    (Method::POST, "/api/projects/{id}/publication-contribution", F::PluginPublish),
    (Method::POST, "/api/remote/enable", F::RemoteAccessEnable),
    (Method::POST, "/api/remote/pair", F::RemoteDevicePair),
    (Method::POST, "/api/mesh/pair", F::MachinePair),
    (Method::POST, "/api/mesh/queue", F::MachineLaunch),
    (Method::POST, "/api/storage-maintenance/archived-cleanup/run", F::StorageCleanup),
    (Method::POST, "/internal/mcp/project/spawn-session", F::AgentSpawnSession),
    (Method::POST, "/internal/mcp/project/send-message", F::AgentMessageSession),
    (Method::POST, "/internal/mcp/workspace/send-message", F::AgentMessageSession),
    (Method::POST, "/internal/mcp/project/read-audit", F::AgentReadProject),
    (Method::POST, "/internal/mcp/workspace/read-audit", F::AgentReadWorkspace),
    (Method::POST, "/internal/mcp/project/create-schedule", F::AgentManageSchedule),
    (Method::POST, "/internal/mcp/project/update-schedule", F::AgentManageSchedule),
    (Method::POST, "/internal/mcp/project/delete-schedule", F::AgentManageSchedule),
    (Method::POST, "/internal/mcp/project/archive-session", F::AgentArchiveSession),
    (Method::POST, "/internal/mcp/workspace/archive-session", F::AgentArchiveSession),
    (Method::POST, "/internal/mcp/project/merge-session", F::AgentMergeSession),
    (Method::POST, "/internal/mcp/project/link-sessions", F::AgentLinkSessions),
    (Method::POST, "/internal/mcp/project/link-remote-session", F::AgentLinkSessions),
    (Method::POST, "/internal/mcp/project/respond-gate", F::AgentAnswerGate),
    (Method::POST, "/internal/mcp/project/ask-ui", F::AgentAskUi),
    (Method::POST, "/internal/mcp/project/visuals/create", F::AgentVisual),
    (Method::POST, "/internal/mcp/project/visuals/edit", F::AgentVisual),
    (Method::POST, "/internal/mcp/project/update-settings", F::AgentUpdateSettings),
    (Method::POST, "/internal/mcp/workspace/update-settings", F::AgentUpdateSettings),
    (Method::POST, "/internal/mcp/project/read-peer-session", F::AgentPeerMachine),
    (Method::POST, "/internal/mcp/project/send-peer-message", F::AgentPeerMachine),
    (Method::POST, "/internal/mcp/project/respond-peer-gate", F::AgentPeerMachine),
];

static BY_ROUTE: LazyLock<HashMap<(Method, &'static str), F>> = LazyLock::new(|| {
    ROUTES
        .iter()
        .map(|(method, path, feature)| ((method.clone(), *path), *feature))
        .collect()
});

/// Counts the features successful requests use. Sits inside the auth layers,
/// whose extensions say who is asking.
pub async fn feature_usage_middleware(request: Request, next: Next) -> Response {
    let used = used_feature(&request);
    let response = next.run(request).await;
    if let Some((feature, source)) = used.filter(|_| response.status().is_success()) {
        super::feature_used(feature, source);
    }
    response
}

fn used_feature(request: &Request) -> Option<(F, FeatureSource)> {
    let path = request.extensions().get::<MatchedPath>()?.as_str();
    // `HashMap` has no borrowed form of a tuple key; a method clone is a copy.
    let feature = *BY_ROUTE.get(&(request.method().clone(), path))?;
    Some((feature, source_of(request)?))
}

/// `None` for a custom tab or a paired machine's service: neither is this app's user.
fn source_of(request: &Request) -> Option<FeatureSource> {
    let extensions = request.extensions();
    if extensions.get::<PluginPrincipal>().is_some() || extensions.get::<NodeAuth>().is_some() {
        return None;
    }
    Some(if request.uri().path().starts_with(MCP_PREFIX) {
        FeatureSource::Agent
    } else if extensions.get::<RemoteContext>().is_some() {
        FeatureSource::Remote
    } else {
        FeatureSource::Desktop
    })
}

/// Counts the features a WebSocket command uses.
pub fn command_used(envelope: &WsEnvelope, source: FeatureSource) {
    for feature in command_features(envelope) {
        super::feature_used(feature, source);
    }
}

/// The features a WebSocket command uses. Model, mode and effort commands are
/// left to the interface: it also sends them on its own, to seed a session.
fn command_features(envelope: &WsEnvelope) -> Vec<F> {
    if envelope.domain != "session" {
        return Vec::new();
    }
    match canonical_session_command_action(&envelope.action) {
        Some(Command::PromptSend) => prompt_features(&envelope.payload),
        Some(Command::BranchFork) => vec![F::ConversationFork],
        Some(Command::BranchRewind) => vec![F::ConversationRewind],
        Some(Command::Compact) => vec![F::ConversationCompact],
        Some(Command::Clear) => vec![F::ConversationClear],
        _ => Vec::new(),
    }
}

/// The part of a `prompt.send` payload that says how it was sent, borrowed:
/// attachments can weigh megabytes.
#[derive(Deserialize)]
struct PromptShape<'a> {
    #[serde(borrow)]
    text: Cow<'a, str>,
    #[serde(default)]
    images: Vec<IgnoredAny>,
    #[serde(default)]
    attachments: Vec<IgnoredAny>,
    new_worktree: Option<IgnoredAny>,
    new_project_branch: Option<IgnoredAny>,
    source: Option<PromptSource>,
}

/// From the presence of its options and the name of a built-in `/cadencr:*`
/// skill. The prompt's text goes nowhere.
fn prompt_features(payload: &serde_json::Value) -> Vec<F> {
    // A malformed prompt is refused, with its error, by its own handler.
    let Ok(prompt) = PromptShape::deserialize(payload) else {
        return Vec::new();
    };
    if matches!(prompt.source, Some(PromptSource::UiSubmission)) {
        return vec![F::UiWidgetAnswer];
    }
    let attached = !prompt.images.is_empty() || !prompt.attachments.is_empty();
    let shell = matches!(parse_user_shell_command(&prompt.text), Some(Ok(_)));
    [
        attached.then_some(F::PromptAttachment),
        shell.then_some(F::PromptShellCommand),
        prompt.new_worktree.map(|_| F::PromptNewWorktree),
        prompt.new_project_branch.map(|_| F::PromptNewBranch),
        invoked_skill(&prompt.text).and_then(skill_feature),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn skill_feature(name: &str) -> Option<F> {
    Some(match name {
        "review" => F::SkillReview,
        "rescue" => F::SkillRescue,
        "status" => F::SkillStatus,
        "parallelize" => F::SkillParallelize,
        "orchestrate" => F::SkillOrchestrate,
        "council" => F::SkillCouncil,
        "race" => F::SkillRace,
        "handoff" => F::SkillHandoff,
        "visualize" => F::SkillVisualize,
        "ui" => F::SkillUi,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    use axum::routing::post;
    use axum::Router;
    use tower::ServiceExt;

    use crate::app_state::AppState;

    async fn state() -> AppState {
        AppState::with_pool(sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap())
    }

    /// Answers with the matched route instead of running its handler.
    async fn probe(request: Request, _next: Next) -> Response {
        match request.extensions().get::<MatchedPath>() {
            Some(path) => path.as_str().to_owned().into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        }
    }

    /// A renamed route would silently read as a feature nobody uses.
    #[tokio::test]
    async fn every_counted_route_is_served_under_exactly_that_pattern() {
        let state = state().await;
        let app = crate::api::build_loopback_routes(&state)
            .merge(crate::domain::remote::public_router().with_state(state.mesh_context()))
            .layer(axum::middleware::from_fn(probe))
            .with_state(state);
        for (method, path, _) in ROUTES {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method.clone())
                        .uri(path.replace(['{', '}'], ""))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let matched = to_bytes(response.into_body(), 4096).await.unwrap();
            assert_eq!(std::str::from_utf8(&matched).unwrap(), *path, "{method}");
        }
        assert_eq!(BY_ROUTE.len(), ROUTES.len(), "a route is listed twice");
    }

    /// The pattern alone would match a route served with another method.
    #[test]
    fn every_counted_public_route_documents_its_method() {
        let unnamed = |path: &str| {
            path.split('/')
                .map(|part| if part.starts_with('{') { "{}" } else { part })
                .collect::<Vec<_>>()
                .join("/")
        };
        let document = serde_json::to_value(crate::api::openapi::api_doc()).unwrap();
        let documented: std::collections::HashSet<(String, String)> = document["paths"]
            .as_object()
            .unwrap()
            .iter()
            .flat_map(|(path, item)| {
                let path = unnamed(path);
                item.as_object()
                    .unwrap()
                    .keys()
                    .map(move |method| (method.to_uppercase(), path.clone()))
            })
            .collect();
        for (method, path, _) in ROUTES.iter().filter(|(_, p, _)| p.starts_with("/api/")) {
            assert!(
                documented.contains(&(method.to_string(), unnamed(path))),
                "{method} {path}"
            );
        }
    }

    #[test]
    fn a_use_is_attributed_to_whoever_asked() {
        let request = |path: &str| Request::builder().uri(path).body(Body::empty()).unwrap();
        let on_the_network = || {
            let mut request = request("/api/git/commit");
            request.extensions_mut().insert(RemoteContext {
                allowed_hosts: Default::default(),
                allowed_origins: Default::default(),
                pepper: Default::default(),
            });
            request
        };
        assert_eq!(
            source_of(&request("/api/git/commit")),
            Some(FeatureSource::Desktop)
        );
        assert_eq!(
            source_of(&request("/internal/mcp/project/spawn-session")),
            Some(FeatureSource::Agent)
        );
        assert_eq!(source_of(&on_the_network()), Some(FeatureSource::Remote));

        let mut peer_service = on_the_network();
        peer_service.extensions_mut().insert(NodeAuth {
            node_id: "peer".into(),
            scopes: Vec::new(),
        });
        assert_eq!(source_of(&peer_service), None);

        let mut custom_tab = request("/api/git/commit");
        custom_tab.extensions_mut().insert(PluginPrincipal {
            plugin_id: "board".into(),
            place: crate::domain::plugin_tabs::grants::Place::conversation(1, 1),
            permissions_hash: String::new(),
            grant_key: String::new(),
            is_process: false,
        });
        assert_eq!(source_of(&custom_tab), None);
    }

    #[tokio::test]
    async fn only_a_listed_route_is_looked_up() {
        let seen = |method: Method, path: &'static str| async move {
            let app = Router::new()
                .route("/api/git/commit", post(|| async {}).get(|| async {}))
                .route("/api/sessions/{session_id}/draft", post(|| async {}))
                .layer(axum::middleware::from_fn(
                    |request: Request, _: Next| async move {
                        used_feature(&request).map_or("none", |(feature, _)| feature.as_str())
                    },
                ));
            let request = Request::builder().method(method).uri(path);
            let response = app.oneshot(request.body(Body::empty()).unwrap()).await;
            let body = to_bytes(response.unwrap().into_body(), 64).await.unwrap();
            String::from_utf8(body.to_vec()).unwrap()
        };
        assert_eq!(seen(Method::POST, "/api/git/commit").await, "git_commit");
        assert_eq!(seen(Method::GET, "/api/git/commit").await, "none");
        assert_eq!(seen(Method::POST, "/api/sessions/7/draft").await, "none");
    }

    #[test]
    fn prompts_report_their_options_and_built_in_skills_only() {
        let sent = |payload: serde_json::Value| {
            command_features(&WsEnvelope::new("session", "prompt.send", payload))
        };
        assert!(sent(serde_json::json!({"text": "secret prompt"})).is_empty());
        assert_eq!(
            sent(serde_json::json!({
                "session_id": "1",
                "text": "/cadencr:review secret-branch",
                "images": [{"base64": "secret", "mimeType": "image/png"}],
                "new_worktree": {"base_branch": "secret"},
            })),
            [F::PromptAttachment, F::PromptNewWorktree, F::SkillReview]
        );
        assert_eq!(
            sent(serde_json::json!({"text": "!ls secret"})),
            [F::PromptShellCommand]
        );
        assert_eq!(
            sent(serde_json::json!({"text": "!x", "source": "ui_submission"})),
            [F::UiWidgetAnswer]
        );
        assert!(sent(serde_json::json!({"text": "/my-private-skill"})).is_empty());
    }

    #[test]
    fn only_deliberate_session_commands_are_counted() {
        let command = |domain: &str, action: &str| {
            command_features(&WsEnvelope::new(domain, action, serde_json::json!({})))
        };
        assert_eq!(command("session", "compact"), [F::ConversationCompact]);
        assert!(command("session", "draft.save").is_empty());
        assert!(command("session", "model.set").is_empty());
        assert!(command("app", "compact").is_empty());
    }

    #[test]
    fn every_built_in_skill_is_counted() {
        for skill in crate::domain::agents::orchestration_skills::ORCHESTRATION_SKILLS {
            assert!(skill_feature(skill.name).is_some(), "{}", skill.name);
        }
    }
}
