//! A project's preferred machine: the `preferred_machine` project setting.
//!
//! The value is a node id, mesh-wide like the node itself. It is one value
//! per repository across the mesh: `domain::mesh::project_pins` publishes a
//! change made here and writes one made elsewhere into this setting. Empty
//! means no preference.

use sqlx::SqlitePool;

use crate::domain::settings_store;
use crate::error::AppError;

pub use crate::domain::settings_allowlist::PREFERRED_MACHINE_KEY;
pub use crate::domain::settings_store::registry::is_preferred_machine_value;

/// The project's preferred machine, `None` when unset or empty. A stored
/// value that is not a node id (a hand-edited settings file) is an error, not
/// a silent "no preference".
pub async fn preferred_machine(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Option<String>, AppError> {
    let value = settings_store::project_get(pool, project_id, PREFERRED_MACHINE_KEY).await?;
    Ok(value.filter(|id| !id.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_canonical_node_id_or_nothing_is_accepted() {
        assert!(is_preferred_machine_value(""));
        assert!(is_preferred_machine_value(
            &crate::shared::cross_machine_id::new_uuid()
        ));
        for bad in [" ", "studio", "3F2504E0-4F89-41D3-9A0C-0305E82C3301"] {
            assert!(!is_preferred_machine_value(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn the_pin_reads_back_empty_means_none_and_garbage_is_an_error() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let project = crate::domain::projects::service::create_project(
            &pool,
            "placement-pin-test",
            dir.path().to_str().unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(preferred_machine(&pool, project.id).await.unwrap(), None);

        let node = crate::shared::cross_machine_id::new_uuid();
        for (stored, read) in [(node.as_str(), Some(node.clone())), ("", None)] {
            settings_store::project_set(&pool, project.id, PREFERRED_MACHINE_KEY, stored)
                .await
                .unwrap();
            assert_eq!(
                preferred_machine(&pool, project.id).await.unwrap(),
                read,
                "{stored:?}"
            );
        }
        settings_store::project_set(&pool, project.id, PREFERRED_MACHINE_KEY, "studio")
            .await
            .unwrap();
        assert!(preferred_machine(&pool, project.id).await.is_err());
    }
}
