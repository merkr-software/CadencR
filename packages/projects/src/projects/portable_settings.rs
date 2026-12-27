//! A project's settings in a form another machine can apply to its own copy
//! of the project (`GET /api/projects/{id}/portable-settings`, the clone
//! endpoint's `settings`).
//!
//! Every project-scoped key the settings store accepts
//! (`PROJECT_ALLOWED_KEYS`: `branch_prefix`, `setup_worktree`, `color`,
//! `default_worktree_mode`, the editor tooling keys, `preferred_machine` (a
//! mesh-wide node id; the receiving machine then brings it in line with the
//! mesh's latest change, `project_pins` in `cadencr-mesh`), …) travels as stored,
//! with one exception: an absolute `icon_path` (a logo picked from outside the
//! repository) names a file on this machine only, so it is left out and
//! listed in `excluded`. A repository-relative `icon_path` travels. Files are
//! never copied: ignored files such as `.env` stay where they are, and
//! `setup_worktree` is the project's own script to keep portable.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use utoipa::ToSchema;

use crate::error::AppError;
use cadencr_base::settings_allowlist::{is_project_key_allowed, PROJECT_ALLOWED_KEYS};
use cadencr_base::settings_store::{self, registry};

/// Project settings as one machine exports them for another.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PortableProjectSettings {
    /// Key → stored value, for every portable project-scoped key that is set.
    pub settings: BTreeMap<String, String>,
    /// Keys set on this machine that do not travel, with why.
    #[serde(default)]
    pub excluded: Vec<ExcludedSetting>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ExcludedSetting {
    pub key: String,
    pub reason: ExclusionReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExclusionReason {
    /// The value is an absolute path on this machine.
    MachineSpecificPath,
}

pub async fn export(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<PortableProjectSettings, AppError> {
    let (_, stored, _) = settings_store::project_map(pool, project_id).await?;
    Ok(portable_from(stored))
}

fn portable_from(stored: BTreeMap<String, String>) -> PortableProjectSettings {
    let mut portable = PortableProjectSettings::default();
    for (key, value) in stored {
        if !is_project_key_allowed(&key) {
            continue;
        }
        if key == "icon_path" && Path::new(&value).is_absolute() {
            portable.excluded.push(ExcludedSetting {
                key,
                reason: ExclusionReason::MachineSpecificPath,
            });
            continue;
        }
        portable.settings.insert(key, value);
    }
    portable
}

/// Refuse a settings map this machine could not apply as given: an unknown
/// key, a value its key does not accept, or an absolute `icon_path`.
pub fn validate(settings: &BTreeMap<String, String>) -> Result<(), AppError> {
    for (key, value) in settings {
        if !is_project_key_allowed(key) {
            return Err(AppError::BadRequest(format!(
                "unknown project settings key: {key}"
            )));
        }
        if key == "icon_path" && Path::new(value).is_absolute() {
            return Err(AppError::BadRequest(
                "icon_path must be relative to the repository".into(),
            ));
        }
        if registry::project_spec(key).is_some_and(|spec| !spec.is_valid(value)) {
            return Err(AppError::BadRequest(format!(
                "invalid value for project setting {key}"
            )));
        }
    }
    Ok(())
}

/// Make project `project_id`'s settings exactly `settings`: given keys are
/// written, every other project-scoped key is removed (back to its default).
pub async fn apply(
    pool: &SqlitePool,
    project_id: i64,
    settings: &BTreeMap<String, String>,
) -> Result<(), AppError> {
    validate(settings)?;
    let entries: BTreeMap<String, Option<String>> = PROJECT_ALLOWED_KEYS
        .iter()
        .map(|key| (key.to_string(), settings.get(*key).cloned()))
        .collect();
    settings_store::project_set_many(pool, project_id, &entries).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn export_keeps_project_keys_and_drops_machine_paths() {
        let portable = portable_from(map(&[
            ("branch_prefix", "rle/"),
            ("setup_worktree", "pnpm install\ncp ../.env .env"),
            ("color", "#22c55e"),
            ("preferred_machine", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"),
            ("icon_path", "/Users/me/Pictures/logo.png"),
            ("not_a_project_key", "x"),
        ]));
        assert_eq!(
            portable.settings,
            map(&[
                ("branch_prefix", "rle/"),
                ("color", "#22c55e"),
                ("preferred_machine", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"),
                ("setup_worktree", "pnpm install\ncp ../.env .env"),
            ])
        );
        assert_eq!(
            portable.excluded,
            vec![ExcludedSetting {
                key: "icon_path".into(),
                reason: ExclusionReason::MachineSpecificPath,
            }]
        );
        let relative = portable_from(map(&[("icon_path", "assets/logo.svg")]));
        assert_eq!(relative.settings, map(&[("icon_path", "assets/logo.svg")]));
    }

    #[test]
    fn validation_refuses_what_cannot_apply() {
        assert!(validate(&map(&[
            ("branch_prefix", "x/"),
            ("default_worktree_mode", "reuse")
        ]))
        .is_ok());
        for bad in [
            map(&[("theme_current", "x")]),
            map(&[("default_worktree_mode", "sometimes")]),
            map(&[("icon_path", "/abs/logo.png")]),
            map(&[("preferred_machine", "Studio")]),
        ] {
            assert!(
                matches!(validate(&bad), Err(AppError::BadRequest(_))),
                "{bad:?}"
            );
        }
    }

    #[tokio::test]
    async fn apply_makes_the_settings_exactly_the_given_ones() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let project = super::super::service::create_project(
            &pool,
            "portable-settings-test",
            dir.path().to_str().unwrap(),
        )
        .await
        .unwrap();
        settings_store::project_set(&pool, project.id, "color", "#000000")
            .await
            .unwrap();

        let wanted = map(&[("branch_prefix", "team/"), ("setup_worktree", "make setup")]);
        apply(&pool, project.id, &wanted).await.unwrap();

        let exported = export(&pool, project.id).await.unwrap();
        assert_eq!(exported.settings, wanted);
        assert!(exported.excluded.is_empty());
    }
}
