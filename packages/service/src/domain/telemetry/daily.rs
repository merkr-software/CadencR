//! What an installation has set up, sent with its daily activity: the options
//! someone sets once and never touches again leave no use to count.

use sqlx::SqlitePool;

use super::models::DailySummary;
use crate::domain::settings_store::{self, registry, registry::ValueKind};
use crate::error::AppError;

/// Settings with a fixed set of values. Free-form ones (names, paths, prompts,
/// models, themes…) must never be listed.
const SETTINGS: &[&str] = &[
    "agent_message_navigator_enabled",
    "agent_restart_resume_enabled",
    "agent_sticky_prompt_enabled",
    "agent_stream_summary_mode",
    "agent_stream_verbosity_mode",
    "animations_enabled",
    "browser_default_mode",
    "browser_mcp_enabled",
    "editor_auto_save",
    "editor_format_on_save",
    "editor_formatter",
    "editor_git_blame",
    "editor_linter",
    "editor_vim_mode",
    "git_diff_view_mode",
    "layout_auto_mode_default",
    "notch_always_on",
    "notification_mode",
    "project_mcp_enabled",
    crate::domain::remote::REMOTE_ENABLED_SETTING,
    "retention_compact_archived_enabled",
    "season_mode",
    "sidebar_block_for_me",
    "sidebar_block_recent",
    "sidebar_block_working",
    "sidebar_conversation_sort",
    "sidebar_density",
    "sidebar_gate_popover",
    "sidebar_lens",
    "sidebar_rail",
    "theme_follow_system",
    "ui_language",
    "workspace_mcp_enabled",
];

/// Counted rows, each sent as a range.
const COUNTS: &[(&str, &str)] = &[
    ("projects", "SELECT COUNT(*) FROM projects"),
    (
        "pinned_conversations",
        "SELECT COUNT(*) FROM features WHERE is_pinned = 1",
    ),
    (
        "active_schedules",
        "SELECT COUNT(*) FROM schedules WHERE enabled = 1",
    ),
    ("custom_actions", "SELECT COUNT(*) FROM custom_actions"),
    ("saved_layouts", "SELECT COUNT(*) FROM feature_layouts"),
    (
        "custom_tabs",
        "SELECT COUNT(DISTINCT plugin_id) FROM plugin_tab_enablements WHERE enabled = 1",
    ),
    (
        "paired_devices",
        "SELECT COUNT(*) FROM remote_devices WHERE revoked_at IS NULL",
    ),
    (
        "push_subscriptions",
        "SELECT COUNT(*) FROM push_subscriptions",
    ),
    (
        "paired_machines",
        "SELECT COUNT(*) FROM mesh_nodes WHERE is_self = 0",
    ),
];

pub async fn read(pool: &SqlitePool) -> Result<DailySummary, AppError> {
    let stored = settings_store::global_snapshot()?;
    let settings = SETTINGS
        .iter()
        .map(|key| {
            (
                *key,
                setting_value(key, stored.get(*key).map(String::as_str)),
            )
        })
        .collect();
    let mut counts = Vec::with_capacity(COUNTS.len());
    for (name, query) in COUNTS {
        let count: i64 = sqlx::query_scalar(*query).fetch_one(pool).await?;
        counts.push((*name, count_range(count)));
    }
    Ok(DailySummary { settings, counts })
}

/// `unset` until someone chooses, so an untouched default shows as such.
fn setting_value(key: &str, stored: Option<&str>) -> &'static str {
    match stored {
        None | Some("") => "unset",
        Some("true") => "true",
        Some("false") => "false",
        Some(value) => match registry::workspace_spec(key).map(|spec| spec.kind) {
            Some(ValueKind::Enum(allowed)) => allowed
                .iter()
                .find(|allowed| **allowed == value)
                .copied()
                .unwrap_or("other"),
            _ => "other",
        },
    }
}

fn count_range(count: i64) -> &'static str {
    match count {
        ..=0 => "0",
        1 => "1",
        2..=5 => "2_to_5",
        6..=20 => "6_to_20",
        _ => "over_20",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listed_settings_exist_and_document_what_is_sent() {
        let doc = include_str!("../../../../../docs/TELEMETRY.md");
        for key in SETTINGS {
            assert!(
                crate::domain::settings_allowlist::is_workspace_key_allowed(key),
                "{key}"
            );
            assert!(doc.contains(&format!("`{key}`")), "{key} is undocumented");
        }
        for (name, _) in COUNTS {
            assert!(doc.contains(&format!("`{name}`")), "{name} is undocumented");
        }
    }

    #[test]
    fn a_stored_value_outside_the_fixed_ones_is_never_sent() {
        assert_eq!(setting_value("sidebar_lens", None), "unset");
        assert_eq!(setting_value("sidebar_lens", Some("status")), "status");
        assert_eq!(
            setting_value("sidebar_lens", Some("/Users/secret")),
            "other"
        );
        assert_eq!(setting_value("season_mode", Some("true")), "true");
        assert_eq!(setting_value("season_mode", Some("secret")), "other");
    }

    #[test]
    fn counts_are_ranges() {
        for (count, range) in [
            (0, "0"),
            (1, "1"),
            (2, "2_to_5"),
            (5, "2_to_5"),
            (20, "6_to_20"),
            (21, "over_20"),
        ] {
            assert_eq!(count_range(count), range);
        }
    }

    #[tokio::test]
    async fn every_count_reads_the_current_schema() {
        let pool = crate::shared::test_db::migrated_pool().await;
        let summary = read(&pool).await.unwrap();
        let mut properties = serde_json::Map::new();
        summary.write_to(&mut properties);
        assert_eq!(properties.len(), SETTINGS.len() + COUNTS.len());
        assert_eq!(properties["count_paired_machines"], "0");
    }
}
