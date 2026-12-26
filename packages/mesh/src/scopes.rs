//! What a node token lets a peer machine do on this one.
//!
//! A node token never grants the device API: a request carrying one reaches
//! only the routes [`required_scope`] names, and only with that scope. Every
//! other route answers `403 MESH_SCOPE_DENIED` to a node token.

use axum::http::Method;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
pub enum NodeScope {
    /// `POST /api/mesh/sync` and `POST /api/mesh/introduce`.
    #[serde(rename = "mesh.sync")]
    MeshSync,
    /// `POST /api/mesh/devices/provision`.
    #[serde(rename = "devices.provision")]
    DevicesProvision,
    /// Read projects, conversations and their transcripts.
    #[serde(rename = "sessions.read")]
    SessionsRead,
    /// Create a conversation and drive its turns.
    #[serde(rename = "sessions.spawn")]
    SessionsSpawn,
    /// Look a project up by origin, clone it, read its portable settings.
    #[serde(rename = "projects.clone")]
    ProjectsClone,
}

/// The scopes a machine grants the machines it pairs with (directly or
/// through an introduction): the whole mesh is one user's machines.
pub const MACHINE_SCOPES: [NodeScope; 5] = [
    NodeScope::MeshSync,
    NodeScope::DevicesProvision,
    NodeScope::SessionsRead,
    NodeScope::SessionsSpawn,
    NodeScope::ProjectsClone,
];

/// Method, path pattern (`{…}` matches one segment) and the scope it needs.
/// Later slices add their mesh routes here.
const NODE_ROUTES: &[(Method, &str, NodeScope)] = &[
    (Method::POST, "/api/mesh/sync", NodeScope::MeshSync),
    (Method::POST, "/api/mesh/introduce", NodeScope::MeshSync),
    (
        Method::POST,
        "/api/mesh/devices/provision",
        NodeScope::DevicesProvision,
    ),
    (Method::GET, "/api/mesh/nodes", NodeScope::SessionsRead),
    (Method::GET, "/api/mesh/self", NodeScope::SessionsRead),
    (Method::GET, "/api/projects", NodeScope::SessionsRead),
    (Method::GET, "/api/projects/{id}", NodeScope::SessionsRead),
    (Method::GET, "/api/features", NodeScope::SessionsRead),
    (Method::GET, "/api/features/{id}", NodeScope::SessionsRead),
    (
        Method::GET,
        "/api/features/{id}/status",
        NodeScope::SessionsRead,
    ),
    (
        Method::GET,
        "/api/features/{id}/sessions",
        NodeScope::SessionsRead,
    ),
    (
        Method::GET,
        "/api/features/{id}/agent-state",
        NodeScope::SessionsRead,
    ),
    (
        Method::GET,
        "/api/features/{id}/row-summary",
        NodeScope::SessionsRead,
    ),
    (
        Method::GET,
        "/api/features/{id}/row-details",
        NodeScope::SessionsRead,
    ),
    (
        Method::GET,
        "/api/sessions/messages/{id}/full",
        NodeScope::SessionsRead,
    ),
    (
        Method::POST,
        "/api/mesh/sessions/{session_uuid}/read",
        NodeScope::SessionsRead,
    ),
    (
        Method::POST,
        "/api/mesh/sessions/{session_uuid}/follow",
        NodeScope::SessionsRead,
    ),
    (Method::POST, "/api/features", NodeScope::SessionsSpawn),
    (Method::POST, "/api/mesh/sessions", NodeScope::SessionsSpawn),
    (
        Method::POST,
        "/api/mesh/sessions/{session_uuid}/messages",
        NodeScope::SessionsSpawn,
    ),
    (
        Method::POST,
        "/api/mesh/sessions/{session_uuid}/gates/respond",
        NodeScope::SessionsSpawn,
    ),
    (
        Method::POST,
        "/api/sessions/{id}/prompts",
        NodeScope::SessionsSpawn,
    ),
    (
        Method::POST,
        "/api/sessions/{id}/interrupt",
        NodeScope::SessionsSpawn,
    ),
    (
        Method::GET,
        "/api/projects/by-origin",
        NodeScope::ProjectsClone,
    ),
    (
        Method::POST,
        "/api/projects/clone",
        NodeScope::ProjectsClone,
    ),
    (
        Method::GET,
        "/api/projects/clone-jobs/{job_id}",
        NodeScope::ProjectsClone,
    ),
    (
        Method::DELETE,
        "/api/projects/clone-jobs/{job_id}",
        NodeScope::ProjectsClone,
    ),
    (
        Method::GET,
        "/api/projects/{id}/portable-settings",
        NodeScope::ProjectsClone,
    ),
];

/// The scope a node token needs for `method path`, or `None` when no node
/// token may call it.
pub fn required_scope(method: &Method, path: &str) -> Option<NodeScope> {
    // Literal routes first: `/api/projects/by-origin` must not read as
    // `/api/projects/{id}`.
    let matching = |literal_only: bool| {
        NODE_ROUTES.iter().find(|(route_method, pattern, _)| {
            route_method == method
                && (!literal_only || !pattern.contains('{'))
                && matches_pattern(pattern, path)
        })
    };
    matching(true)
        .or_else(|| matching(false))
        .map(|(_, _, scope)| *scope)
}

fn matches_pattern(pattern: &str, path: &str) -> bool {
    let mut pattern_parts = pattern.split('/');
    let mut path_parts = path.split('/');
    loop {
        match (pattern_parts.next(), path_parts.next()) {
            (None, None) => return true,
            (Some(expected), Some(actual)) => {
                if !segment_matches(expected, actual) {
                    return false;
                }
            }
            _ => return false,
        }
    }
}

/// `{id}` is a row id (digits only, so `/api/features/active` is not
/// `/api/features/{id}`); any other `{name}` is one non-empty segment.
fn segment_matches(expected: &str, actual: &str) -> bool {
    match expected
        .strip_prefix('{')
        .and_then(|rest| rest.strip_suffix('}'))
    {
        Some("id") => !actual.is_empty() && actual.bytes().all(|byte| byte.is_ascii_digit()),
        Some(_) => !actual.is_empty(),
        None => expected == actual,
    }
}

/// A node token reached a route its scopes do not cover.
pub fn scope_denied() -> crate::error::AppError {
    crate::error::AppError::coded(
        axum::http::StatusCode::FORBIDDEN,
        "MESH_SCOPE_DENIED",
        "A node token cannot call this endpoint",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_serialize_with_dotted_names() {
        let json = serde_json::to_string(&MACHINE_SCOPES).unwrap();
        assert_eq!(
            json,
            r#"["mesh.sync","devices.provision","sessions.read","sessions.spawn","projects.clone"]"#
        );
        let parsed: Vec<NodeScope> = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, MACHINE_SCOPES);
        assert!(serde_json::from_str::<NodeScope>(r#""admin""#).is_err());
    }

    #[test]
    fn mesh_routes_need_their_scope() {
        assert_eq!(
            required_scope(&Method::POST, "/api/mesh/sync"),
            Some(NodeScope::MeshSync)
        );
        assert_eq!(
            required_scope(&Method::POST, "/api/mesh/devices/provision"),
            Some(NodeScope::DevicesProvision)
        );
        assert_eq!(
            required_scope(&Method::GET, "/api/features/42/agent-state"),
            Some(NodeScope::SessionsRead)
        );
        assert_eq!(
            required_scope(&Method::POST, "/api/projects/clone"),
            Some(NodeScope::ProjectsClone)
        );
        assert_eq!(
            required_scope(&Method::GET, "/api/projects/by-origin"),
            Some(NodeScope::ProjectsClone)
        );
        assert_eq!(
            required_scope(&Method::GET, "/api/projects/7"),
            Some(NodeScope::SessionsRead)
        );
        assert_eq!(
            required_scope(&Method::GET, "/api/projects/clone-jobs/job-7f3a"),
            Some(NodeScope::ProjectsClone)
        );
        // A handed-over conversation, and reading one by its uuid.
        assert_eq!(
            required_scope(&Method::POST, "/api/mesh/sessions"),
            Some(NodeScope::SessionsSpawn)
        );
        assert_eq!(
            required_scope(
                &Method::POST,
                "/api/mesh/sessions/0b1c2d3e-0000-4000-8000-000000000000/read"
            ),
            Some(NodeScope::SessionsRead)
        );
        // Following it, and driving it from the machine that follows.
        let uuid = "0b1c2d3e-0000-4000-8000-000000000000";
        assert_eq!(
            required_scope(&Method::POST, &format!("/api/mesh/sessions/{uuid}/follow")),
            Some(NodeScope::SessionsRead)
        );
        for path in ["messages", "gates/respond"] {
            assert_eq!(
                required_scope(&Method::POST, &format!("/api/mesh/sessions/{uuid}/{path}")),
                Some(NodeScope::SessionsSpawn),
                "{path}"
            );
        }
        assert_eq!(required_scope(&Method::GET, "/api/mesh/sessions"), None);
    }

    #[test]
    fn the_device_api_is_out_of_reach_of_node_tokens() {
        for (method, path) in [
            (Method::GET, "/api/mesh/device-bundle"),
            (Method::DELETE, "/api/features/1"),
            (Method::PUT, "/api/features/1/title"),
            (Method::GET, "/api/git/status"),
            (Method::GET, "/ws"),
            (Method::GET, "/api/features/1/agent-state/extra"),
            (Method::GET, "/api/features//agent-state"),
            (Method::POST, "/api/mesh/sync/"),
            // Literal routes next to `{id}` ones: ids are digits only.
            (Method::GET, "/api/features/active"),
            (Method::GET, "/api/features/pinned"),
            (Method::GET, "/api/features/ports"),
            (Method::GET, "/api/projects/abc"),
            (Method::GET, "/api/mesh/sync"),
        ] {
            assert_eq!(required_scope(&method, path), None, "{method} {path}");
        }
    }
}
