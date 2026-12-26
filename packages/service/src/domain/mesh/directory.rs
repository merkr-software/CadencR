//! The machines an agent may name: this one, then every paired machine, by
//! name. Read straight from `mesh_nodes`, so a prompt expansion or an MCP
//! call can check a machine id without the mesh runtime.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use super::peers;
use crate::domain::agents::orchestration_skills::{MachineRef, SkillMachines};
use crate::error::AppError;
use crate::shared::cross_machine_id::session_uuid;

/// One machine of the mesh, as an agent names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownMachine {
    pub id: String,
    pub name: String,
    pub is_self: bool,
}

/// This machine first, then every paired machine by name.
pub async fn known_machines(pool: &SqlitePool) -> Result<Vec<KnownMachine>, AppError> {
    let this: Option<(String, String)> =
        sqlx::query_as("SELECT id, name FROM mesh_nodes WHERE is_self = 1 LIMIT 1")
            .fetch_optional(pool)
            .await?;
    let Some((id, name)) = this else {
        return Err(AppError::coded(
            StatusCode::SERVICE_UNAVAILABLE,
            "MESH_SELF_UNKNOWN",
            "This machine's mesh identity is not recorded yet; try again in a moment",
        ));
    };
    let mut machines = vec![KnownMachine {
        id,
        name,
        is_self: true,
    }];
    machines.extend(
        peers::list(pool)
            .await?
            .into_iter()
            .map(|peer| KnownMachine {
                id: peer.id,
                name: peer.name,
                is_self: false,
            }),
    );
    Ok(machines)
}

/// The machine `id` names, or an error listing the machines that exist.
pub fn find<'a>(machines: &'a [KnownMachine], id: &str) -> Result<&'a KnownMachine, AppError> {
    machines
        .iter()
        .find(|machine| machine.id == id)
        .ok_or_else(|| unknown_machine(id, machines))
}

pub fn unknown_machine(id: &str, machines: &[KnownMachine]) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "MESH_UNKNOWN_MACHINE",
        format!(
            "No machine of this mesh has id `{id}`. Known machines: {}.",
            describe(machines)
        ),
    )
}

/// `Studio (`id`, this machine), Laptop (`id`)`.
pub fn describe(machines: &[KnownMachine]) -> String {
    machines
        .iter()
        .map(|machine| {
            let this = if machine.is_self {
                ", this machine"
            } else {
                ""
            };
            format!("{} (`{}`{this})", machine.name, machine.id)
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// This machine and the one `target_id` names, for a skill that starts work
/// on it from session `session_id`.
pub(crate) async fn skill_machines(
    pool: &SqlitePool,
    session_id: i64,
    target_id: &str,
) -> Result<SkillMachines, AppError> {
    let machines = known_machines(pool).await?;
    let target = find(&machines, target_id)?;
    let source = machines
        .iter()
        .find(|machine| machine.is_self)
        .ok_or_else(|| AppError::internal("This machine's mesh identity is not recorded yet"))?;
    let session_uuid = session_uuid(pool, session_id).await.map_err(|error| {
        AppError::internal(format!("Failed to read this session's id: {error}"))
    })?;
    let named = |machine: &KnownMachine| MachineRef {
        id: machine.id.clone(),
        name: machine.name.clone(),
    };
    Ok(SkillMachines {
        source: named(source),
        target: named(target),
        session_uuid,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine(id: &str, name: &str, is_self: bool) -> KnownMachine {
        KnownMachine {
            id: id.into(),
            name: name.into(),
            is_self,
        }
    }

    #[test]
    fn an_unknown_id_lists_the_known_machines() {
        let machines = [machine("a", "Studio", true), machine("b", "Laptop", false)];
        assert_eq!(find(&machines, "b").unwrap().name, "Laptop");
        let error = find(&machines, "zz").unwrap_err();
        assert_eq!(error.code(), "MESH_UNKNOWN_MACHINE");
        assert_eq!(
            error.to_string(),
            "No machine of this mesh has id `zz`. Known machines: Studio (`a`, this machine), \
             Laptop (`b`)."
        );
    }

    #[tokio::test]
    async fn this_machine_comes_first_and_an_unrecorded_one_is_an_error() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE mesh_nodes (id TEXT PRIMARY KEY, name TEXT NOT NULL, os TEXT NOT NULL,
                 arch TEXT NOT NULL, cadencr_version TEXT NOT NULL, headless INTEGER NOT NULL,
                 is_self INTEGER NOT NULL, capabilities TEXT, urls TEXT, base_url TEXT,
                 fingerprint TEXT, endpoint_from_self INTEGER NOT NULL DEFAULT 0,
                 outbound_token TEXT, advert_version TEXT,
                 last_seen_at TEXT, last_error TEXT, identity_key TEXT);
             CREATE TABLE mesh_revocations (kind TEXT, subject TEXT, revoked_at TEXT,
                 lifted_at TEXT);",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            known_machines(&pool).await.unwrap_err().code(),
            "MESH_SELF_UNKNOWN"
        );
        sqlx::raw_sql(
            "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, headless, is_self)
             VALUES ('p', 'Zed', 'linux', 'x86_64', '1', 0, 0),
                    ('s', 'Studio', 'macos', 'aarch64', '1', 0, 1),
                    ('q', 'Alpha', 'linux', 'x86_64', '1', 1, 0);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let names: Vec<String> = known_machines(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|machine| machine.name)
            .collect();
        assert_eq!(names, ["Studio", "Alpha", "Zed"]);
    }
}
