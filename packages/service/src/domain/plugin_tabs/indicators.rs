//! What a custom tab shows on its button and on its conversation's sidebar row
//! (`docs/CUSTOM_TABS.md` §4.8).
//!
//! One list per conversation and plugin, the most important indicator first,
//! kept as the plugin last set it: it outlives the tab's view, which closes
//! soon after its conversation leaves the screen, and a restart. It goes when
//! the plugin clears it, when its tab is closed ([`clear`]), and when the
//! plugin may no longer run in that project — turned off, blocked, removed
//! ([`clear_where_off`]).

mod item;

use std::collections::HashMap;

use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::broadcast;
use utoipa::ToSchema;

pub use self::item::{PluginIndicator, PluginIndicatorIcon, PluginIndicatorTone};
use super::enablement;
use super::registry::{self, LocalTab};
use super::watcher::PluginTabChangedEvent;
use crate::error::AppError;
use crate::shared::discard::IgnoreClosed;

/// What a tab's button has room for.
pub const MAX_INDICATORS: usize = 3;
/// How old a list set again unchanged may read before its date is moved: a
/// plugin that polls would otherwise write a row at every pass.
const UNCHANGED_REFRESH_SECONDS: i64 = 60;

/// What one plugin shows on one conversation. Never empty: the sidebar row
/// shows the first indicator, the tab's button all of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PluginTabIndicators {
    pub feature_id: i64,
    pub plugin_id: String,
    pub indicators: Vec<PluginIndicator>,
    /// When the plugin last set them (RFC 3339, UTC).
    pub updated_at: String,
}

/// `app/plugin_indicators_changed`: one conversation's indicators of one plugin
/// now read `shown`, or are gone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PluginIndicatorsChangedEvent {
    pub feature_id: i64,
    pub plugin_id: String,
    pub shown: Option<PluginTabIndicators>,
}

pub type IndicatorEvents = broadcast::Sender<PluginIndicatorsChangedEvent>;

type Row = (i64, String, String, String);

/// `None` for a list this version cannot read: a newer one stored it, before
/// the user went back. The plugin sets it again when its tab connects.
fn from_row((feature_id, plugin_id, indicators, updated_at): Row) -> Option<PluginTabIndicators> {
    match serde_json::from_str(&indicators) {
        Ok(indicators) => Some(PluginTabIndicators {
            feature_id,
            plugin_id,
            indicators,
            updated_at,
        }),
        Err(error) => {
            tracing::warn!(plugin_id, feature_id, "unreadable indicators: {error}");
            None
        }
    }
}

/// Every plugin's indicators, by conversation then plugin.
pub async fn list(pool: &SqlitePool) -> Result<Vec<PluginTabIndicators>, AppError> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT feature_id, plugin_id, indicators, updated_at \
         FROM plugin_tab_indicators ORDER BY feature_id, plugin_id",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().filter_map(from_row).collect())
}

/// Show `indicators` for `plugin_id` in `feature_id`, replacing what it showed;
/// an empty list shows nothing. The same list again only moves its date, once
/// a minute at most.
pub async fn set(
    pool: &SqlitePool,
    events: &IndicatorEvents,
    plugin_id: &str,
    feature_id: i64,
    indicators: Vec<PluginIndicator>,
) -> Result<(), AppError> {
    if indicators.is_empty() {
        return clear(pool, events, plugin_id, feature_id).await;
    }
    if indicators.len() > MAX_INDICATORS {
        return Err(AppError::BadRequest(format!(
            "a tab shows at most {MAX_INDICATORS} indicators"
        )));
    }
    let indicators = indicators
        .into_iter()
        .map(PluginIndicator::checked)
        .collect::<Result<Vec<_>, _>>()?;
    let stored = serde_json::to_string(&indicators)
        .map_err(|error| AppError::internal(error.to_string()))?;
    let updated_at: Option<String> = sqlx::query_scalar(
        "INSERT INTO plugin_tab_indicators (feature_id, plugin_id, indicators) VALUES (?, ?, ?) \
         ON CONFLICT (feature_id, plugin_id) DO UPDATE SET \
             indicators = excluded.indicators, updated_at = excluded.updated_at \
         WHERE indicators <> excluded.indicators \
             OR unixepoch(updated_at) <= unixepoch(excluded.updated_at) - ? \
         RETURNING updated_at",
    )
    .bind(feature_id)
    .bind(plugin_id)
    .bind(stored)
    .bind(UNCHANGED_REFRESH_SECONDS)
    .fetch_optional(pool)
    .await?;
    if let Some(updated_at) = updated_at {
        let shown = PluginTabIndicators {
            feature_id,
            plugin_id: plugin_id.to_string(),
            indicators,
            updated_at,
        };
        announce(events, feature_id, plugin_id, Some(shown));
    }
    Ok(())
}

/// Stop showing `plugin_id` in `feature_id`; showing nothing already is fine.
pub async fn clear(
    pool: &SqlitePool,
    events: &IndicatorEvents,
    plugin_id: &str,
    feature_id: i64,
) -> Result<(), AppError> {
    let deleted =
        sqlx::query("DELETE FROM plugin_tab_indicators WHERE plugin_id = ? AND feature_id = ?")
            .bind(plugin_id)
            .bind(feature_id)
            .execute(pool)
            .await?
            .rows_affected();
    if deleted > 0 {
        announce(events, feature_id, plugin_id, None);
    }
    Ok(())
}

/// Clear `plugin_id`'s indicators in every project where it may not run now.
pub async fn clear_where_off(
    pool: &SqlitePool,
    events: &IndicatorEvents,
    plugin_id: &str,
) -> Result<(), AppError> {
    let shown: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT i.feature_id, f.project_id FROM plugin_tab_indicators i \
         JOIN features f ON f.id = i.feature_id WHERE i.plugin_id = ?",
    )
    .bind(plugin_id)
    .fetch_all(pool)
    .await?;
    if shown.is_empty() {
        return Ok(());
    }
    let tab = match registry::get(plugin_id).await {
        Ok(tab) => Some(tab),
        Err(error) if error.coded_error_or("") == "PLUGIN_TAB_NOT_FOUND" => None,
        Err(error) => return Err(error),
    };
    let being_edited = tab.as_ref().is_some_and(being_edited);
    let mut runs_in = HashMap::<i64, bool>::new();
    for (feature_id, project_id) in shown {
        let runs = match (runs_in.get(&project_id), &tab) {
            (Some(runs), _) => *runs,
            (None, None) => false,
            (None, Some(_)) if being_edited => {
                enablement::stored(pool, plugin_id, Some(project_id))
                    .await?
                    .switched_on()
            }
            (None, Some(tab)) => {
                enablement::resolve(pool, tab, Some(project_id))
                    .await?
                    .effective
            }
        };
        runs_in.insert(project_id, runs);
        if !runs {
            clear(pool, events, plugin_id, feature_id).await?;
        }
    }
    Ok(())
}

/// A `tab.json` its author is editing breaks for a moment: that turns nothing
/// off. An installed one is nobody's to repair, so it no longer runs.
fn being_edited(tab: &LocalTab) -> bool {
    !tab.is_managed() && tab.blocked.is_none() && tab.valid_manifest().is_none()
}

/// Follow the plugins for the life of the process: one turned off, blocked or
/// removed takes its indicators with it, including while Cadencr was closed.
pub async fn follow_plugins(
    pool: SqlitePool,
    indicators: IndicatorEvents,
    mut plugins: broadcast::Receiver<PluginTabChangedEvent>,
) {
    check_all(&pool, &indicators).await;
    loop {
        match plugins.recv().await {
            Ok(event) if event.configuration => {}
            Ok(event) => check(&pool, &indicators, &event.plugin_id).await,
            Err(broadcast::error::RecvError::Lagged(_)) => check_all(&pool, &indicators).await,
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

async fn check_all(pool: &SqlitePool, indicators: &IndicatorEvents) {
    let shown: Result<Vec<String>, _> =
        sqlx::query_scalar("SELECT DISTINCT plugin_id FROM plugin_tab_indicators")
            .fetch_all(pool)
            .await;
    match shown {
        Ok(plugin_ids) => {
            for plugin_id in plugin_ids {
                check(pool, indicators, &plugin_id).await;
            }
        }
        Err(error) => tracing::warn!("cannot list the plugins with an indicator: {error}"),
    }
}

async fn check(pool: &SqlitePool, indicators: &IndicatorEvents, plugin_id: &str) {
    if let Err(error) = clear_where_off(pool, indicators, plugin_id).await {
        tracing::warn!(plugin_id, "cannot check the plugin's indicators: {error}");
    }
}

fn announce(
    events: &IndicatorEvents,
    feature_id: i64,
    plugin_id: &str,
    shown: Option<PluginTabIndicators>,
) {
    // `send` only fails when no client is subscribed — nobody to tell.
    events
        .send(PluginIndicatorsChangedEvent {
            feature_id,
            plugin_id: plugin_id.to_string(),
            shown,
        })
        .ignore_closed();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::plugin_tabs::test_support::{
        insert_conversation, insert_project, pool, write_tab,
    };
    use crate::domain::plugin_tabs::{consent, managed};

    fn failing(count: &str) -> PluginIndicator {
        PluginIndicator {
            icon: PluginIndicatorIcon::X,
            text: Some(count.into()),
            tone: PluginIndicatorTone::Error,
            tooltip: Some("2 jobs failed".into()),
        }
    }

    fn waiting() -> PluginIndicator {
        PluginIndicator {
            icon: PluginIndicatorIcon::Clock,
            text: None,
            tone: PluginIndicatorTone::Neutral,
            tooltip: None,
        }
    }

    /// Tab `graph`, consented and on everywhere.
    async fn graph_is_on(pool: &SqlitePool) {
        write_tab("graph", serde_json::json!({}));
        let tab = registry::get("graph").await.unwrap();
        let hash = tab.permissions_hash().unwrap();
        consent::record(pool, "graph", &hash).await.unwrap();
        enablement::set(pool, &tab, None, Some(true)).await.unwrap();
    }

    #[tokio::test]
    async fn the_last_list_is_kept_announced_and_cleared() {
        let pool = pool().await;
        let feature = insert_conversation(&pool, insert_project(&pool, "a").await).await;
        let (events, mut heard) = broadcast::channel(8);
        let show = |indicators| set(&pool, &events, "ci", feature, indicators);

        show(vec![failing("2"), waiting()]).await.unwrap();
        let shown = list(&pool).await.unwrap();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].indicators, [failing("2"), waiting()]);
        assert_eq!(heard.recv().await.unwrap().shown, Some(shown[0].clone()));

        // The same list again says nothing new.
        show(vec![failing("2"), waiting()]).await.unwrap();
        assert!(heard.try_recv().is_err());
        // Until its date reads old: the hover says how fresh it is.
        sqlx::query("UPDATE plugin_tab_indicators SET updated_at = '2026-01-01T00:00:00Z'")
            .execute(&pool)
            .await
            .unwrap();
        show(vec![failing("2"), waiting()]).await.unwrap();
        let refreshed = heard.recv().await.unwrap().shown.unwrap();
        assert!(refreshed.updated_at.as_str() > "2026-01-01T00:00:00Z");

        // The order is part of what it says: the first one goes to the sidebar.
        show(vec![waiting(), failing("2")]).await.unwrap();
        let reordered = heard.recv().await.unwrap().shown.unwrap();
        assert_eq!(reordered.indicators, [waiting(), failing("2")]);

        show(Vec::new()).await.unwrap();
        assert_eq!(heard.recv().await.unwrap().shown, None);
        show(Vec::new()).await.unwrap();
        assert!(heard.try_recv().is_err(), "nothing was shown any more");
        assert!(list(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_refused_list_leaves_the_last_one() {
        let pool = pool().await;
        let feature = insert_conversation(&pool, insert_project(&pool, "a").await).await;
        let (events, _heard) = broadcast::channel(8);
        let show = |indicators| set(&pool, &events, "ci", feature, indicators);
        show(vec![failing("2")]).await.unwrap();
        for refused in [
            vec![waiting(); MAX_INDICATORS + 1],
            vec![waiting(), failing("12345")],
        ] {
            assert!(matches!(show(refused).await, Err(AppError::BadRequest(_))));
        }
        assert_eq!(list(&pool).await.unwrap()[0].indicators, [failing("2")]);
    }

    /// Stored by a newer Cadencr, before the user went back to this one.
    #[tokio::test]
    async fn a_list_this_version_cannot_read_hides_no_other() {
        let pool = pool().await;
        let feature = insert_conversation(&pool, insert_project(&pool, "a").await).await;
        let (events, _heard) = broadcast::channel(8);
        for plugin in ["ci", "newer"] {
            set(&pool, &events, plugin, feature, vec![failing("2")])
                .await
                .unwrap();
        }
        sqlx::query(
            "UPDATE plugin_tab_indicators SET indicators = '[{\"icon\":\"hologram\"}]' \
             WHERE plugin_id = 'newer'",
        )
        .execute(&pool)
        .await
        .unwrap();
        let shown = list(&pool).await.unwrap();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].plugin_id, "ci");
    }

    #[tokio::test]
    async fn a_plugin_turned_off_or_removed_takes_its_indicators_with_it() {
        let pool = pool().await;
        let (a, b) = (
            insert_project(&pool, "a").await,
            insert_project(&pool, "b").await,
        );
        let (in_a, in_b) = (
            insert_conversation(&pool, a).await,
            insert_conversation(&pool, b).await,
        );
        let (events, _heard) = broadcast::channel(8);
        graph_is_on(&pool).await;
        for feature in [in_a, in_b] {
            set(&pool, &events, "graph", feature, vec![failing("1")])
                .await
                .unwrap();
        }
        let shown_in = || async {
            let shown = list(&pool).await.unwrap();
            shown.iter().map(|i| i.feature_id).collect::<Vec<_>>()
        };

        clear_where_off(&pool, &events, "graph").await.unwrap();
        assert_eq!(shown_in().await, [in_a, in_b], "on in both projects");
        let tab = registry::get("graph").await.unwrap();
        enablement::set(&pool, &tab, Some(a), Some(false))
            .await
            .unwrap();
        clear_where_off(&pool, &events, "graph").await.unwrap();
        assert_eq!(shown_in().await, [in_b], "off in one project");

        let manifest = tab.report.directory.join("tab.json");
        let valid = std::fs::read(&manifest).unwrap();
        for broken in ["{", "{}"] {
            std::fs::write(&manifest, broken).unwrap();
            clear_where_off(&pool, &events, "graph").await.unwrap();
            assert_eq!(shown_in().await, [in_b], "`tab.json` is being edited");
        }
        std::fs::write(&manifest, valid).unwrap();

        std::fs::remove_dir_all(&tab.report.directory).unwrap();
        clear_where_off(&pool, &events, "graph").await.unwrap();
        assert!(shown_in().await.is_empty(), "removed");
    }

    #[tokio::test]
    async fn only_a_broken_tab_made_here_is_being_edited() {
        write_tab("graph", serde_json::json!({}));
        assert!(!being_edited(&registry::get("graph").await.unwrap()));

        write_tab("graph", serde_json::json!({ "entry": 1 }));
        let mut tab = registry::get("graph").await.unwrap();
        assert!(being_edited(&tab));
        tab.report.directory = managed::storage::root().join("graph");
        assert!(!being_edited(&tab), "installed");
    }

    /// A plugin removed while Cadencr was closed, then one turned off while it
    /// runs.
    #[tokio::test]
    async fn following_the_plugins_starts_with_what_was_missed() {
        let pool = pool().await;
        let feature = insert_conversation(&pool, insert_project(&pool, "a").await).await;
        let (events, mut heard) = broadcast::channel(8);
        graph_is_on(&pool).await;
        for plugin in ["gone", "graph"] {
            set(&pool, &events, plugin, feature, vec![failing("1")])
                .await
                .unwrap();
            heard.recv().await.unwrap();
        }
        let (plugins, changes) = broadcast::channel(8);
        let following = tokio::spawn(follow_plugins(pool.clone(), events, changes));
        let gone = heard.recv().await.unwrap();
        assert_eq!((gone.plugin_id.as_str(), gone.shown), ("gone", None));

        let tab = registry::get("graph").await.unwrap();
        enablement::set(&pool, &tab, None, Some(false))
            .await
            .unwrap();
        plugins
            .send(PluginTabChangedEvent::plugin("graph"))
            .unwrap();
        let off = heard.recv().await.unwrap();
        assert_eq!((off.plugin_id.as_str(), off.shown), ("graph", None));
        drop(plugins);
        following.await.unwrap();
    }
}
