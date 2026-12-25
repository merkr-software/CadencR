//! Routes of a tab's indicators (`docs/CUSTOM_TABS.md` §4.8): the
//! plugin sets its own (plugin token, loopback), every client reads them all
//! and the desktop drops a closed tab's (main token).

use axum::extract::{Json, Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, put};
use axum::Router;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::indicators::{self, PluginIndicator, PluginTabIndicators};
use super::plugin_routes::granted_manifest;
use super::principal::PluginPrincipal;
use super::registry;
use crate::app_state::AppState;
use crate::error::AppError;

pub fn plugin_indicator_router() -> Router<AppState> {
    Router::new().route("/api/plugin-indicators", get(plugin_indicators_handler))
}

pub(super) fn plugin_indicator_loopback_router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/plugin-tabs/self/indicators",
            put(plugin_tab_self_set_indicators_handler),
        )
        .route(
            "/api/plugin-tabs/{id}/indicators/{feature_id}",
            delete(plugin_tab_close_indicators_handler),
        )
}

/// How the sidebar names a plugin that shows indicators.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PluginIndicatorSource {
    pub plugin_id: String,
    pub name: String,
}

/// Every indicator shown on a conversation, and the plugins they come from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PluginIndicatorList {
    pub plugins: Vec<PluginIndicatorSource>,
    pub shown: Vec<PluginTabIndicators>,
}

/// What a tab shows from now on.
#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetPluginIndicatorsRequest {
    /// The most important first: it is the one the sidebar row shows. At most
    /// 3; none clears them.
    pub indicators: Vec<PluginIndicator>,
}

/// The indicators plugins show on the sidebar's conversations. Followed live
/// with `app/subscribe.plugin_indicator_events`.
#[utoipa::path(
    get,
    path = "/api/plugin-indicators",
    responses((status = 200, body = PluginIndicatorList))
)]
pub async fn plugin_indicators_handler(
    State(state): State<AppState>,
) -> Result<Json<PluginIndicatorList>, AppError> {
    let mut shown = indicators::list(&state.read_pool).await?;
    let mut plugins = Vec::<PluginIndicatorSource>::new();
    if !shown.is_empty() {
        for tab in registry::list().await? {
            let shows = shown.iter().any(|tabs| tabs.plugin_id == tab.id);
            if !shows {
                continue;
            }
            // Its author may be editing `tab.json`: the folder names it then.
            let name = tab.manifest().map(|manifest| manifest.name.clone());
            plugins.push(PluginIndicatorSource {
                name: name.unwrap_or_else(|| tab.id.clone()),
                plugin_id: tab.id,
            });
        }
    }
    // Removed a moment ago, its indicators about to follow.
    shown.retain(|tabs| {
        plugins
            .iter()
            .any(|plugin| plugin.plugin_id == tabs.plugin_id)
    });
    Ok(Json(PluginIndicatorList { plugins, shown }))
}

/// Show indicators on the tab's button, the first one on its conversation's
/// sidebar row too (plugin token). They replace the last ones and stay until
/// cleared, the tab is closed, or the plugin is turned off or removed. 403
/// `PLUGIN_BINDING_DENIED` for a page, 409 `PLUGIN_TAB_CLOSED` for a backend
/// whose tab is closed.
#[utoipa::path(
    put,
    path = "/api/plugin-tabs/self/indicators",
    request_body = SetPluginIndicatorsRequest,
    responses((status = 204))
)]
pub async fn plugin_tab_self_set_indicators_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
    Json(body): Json<SetPluginIndicatorsRequest>,
) -> Result<StatusCode, AppError> {
    let conversation = principal.place.require_conversation()?;
    granted_manifest(&state, &principal).await?;
    let (pool, events) = (&state.write_pool, &state.plugin_indicator_events_tx);
    let (plugin_id, feature_id) = (principal.plugin_id.as_str(), conversation.feature_id);
    // A backend outlives its tab by up to 30 s: what it still says then must
    // not come back on the row its tab's closing just cleared.
    let shows = !body.indicators.is_empty();
    let closed = || {
        let open = state.plugin_tab_presence.is_open(plugin_id, feature_id);
        principal.is_process && shows && !open
    };
    if closed() {
        return Err(tab_closed());
    }
    indicators::set(pool, events, plugin_id, feature_id, body.indicators).await?;
    // Closed between the two: its clearing may have come before this list.
    if closed() {
        indicators::clear(pool, events, plugin_id, feature_id).await?;
        return Err(tab_closed());
    }
    Ok(StatusCode::NO_CONTENT)
}

fn tab_closed() -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "PLUGIN_TAB_CLOSED",
        "the tab is closed in this conversation; its indicators went with it",
    )
}

/// The tab was closed in this conversation: its indicators go, and a backend
/// still winding down can no longer set any.
#[utoipa::path(
    delete,
    path = "/api/plugin-tabs/{id}/indicators/{feature_id}",
    params(("id" = String, Path,), ("feature_id" = i64, Path,)),
    responses((status = 204))
)]
pub async fn plugin_tab_close_indicators_handler(
    State(state): State<AppState>,
    Path((id, feature_id)): Path<(String, i64)>,
) -> Result<StatusCode, AppError> {
    state.plugin_tab_presence.release_tab(&id, feature_id);
    indicators::clear(
        &state.write_pool,
        &state.plugin_indicator_events_tx,
        &id,
        feature_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::plugin_tabs::grants::Place;
    use crate::domain::plugin_tabs::indicators::{PluginIndicatorIcon, PluginIndicatorTone};
    use crate::domain::plugin_tabs::test_support::{
        error_code, insert_conversation, insert_project, pool, write_tab,
    };

    async fn state() -> (AppState, i64, i64) {
        let pool = pool().await;
        let project = insert_project(&pool, "a").await;
        let feature = insert_conversation(&pool, project).await;
        (AppState::with_pool(pool), project, feature)
    }

    async fn principal(place: Place, is_process: bool) -> PluginPrincipal {
        let tab = registry::get("graph").await.unwrap();
        PluginPrincipal {
            plugin_id: "graph".into(),
            place,
            permissions_hash: tab.permissions_hash().unwrap(),
            grant_key: String::new(),
            is_process,
        }
    }

    fn waiting(count: &str) -> SetPluginIndicatorsRequest {
        SetPluginIndicatorsRequest {
            indicators: vec![PluginIndicator {
                icon: PluginIndicatorIcon::Clock,
                text: Some(count.into()),
                tone: PluginIndicatorTone::Warning,
                tooltip: None,
            }],
        }
    }

    #[tokio::test]
    async fn the_list_names_the_plugins_that_show_something() {
        let (state, project, feature) = state().await;
        write_tab("graph", serde_json::json!({}));
        write_tab("silent", serde_json::json!({}));
        let read = || plugin_indicators_handler(State(state.clone()));
        let empty = PluginIndicatorList {
            plugins: Vec::new(),
            shown: Vec::new(),
        };
        assert_eq!(read().await.unwrap().0, empty);

        let tab = principal(Place::conversation(project, feature), false).await;
        let set = |body| {
            plugin_tab_self_set_indicators_handler(State(state.clone()), tab.clone(), Json(body))
        };
        set(waiting("3")).await.unwrap();
        let list = read().await.unwrap().0;
        assert_eq!(list.plugins.len(), 1);
        assert_eq!(list.plugins[0].plugin_id, "graph");
        assert_eq!(list.shown[0].feature_id, feature);
        assert_eq!(list.shown[0].indicators, waiting("3").indicators);

        write_tab("graph", serde_json::json!({ "name": 3 }));
        let edited = read().await.unwrap().0;
        assert_eq!(
            edited.plugins[0].name, "graph",
            "`tab.json` is being edited"
        );
        assert_eq!(edited.shown, list.shown);
        write_tab("graph", serde_json::json!({}));

        set(Default::default()).await.unwrap();
        assert_eq!(read().await.unwrap().0, empty);
    }

    #[tokio::test]
    async fn a_backend_cannot_bring_back_a_closed_tabs_indicators() {
        let (state, project, feature) = state().await;
        write_tab("graph", serde_json::json!({}));
        let backend = principal(Place::conversation(project, feature), true).await;
        let set = |body| {
            plugin_tab_self_set_indicators_handler(
                State(state.clone()),
                backend.clone(),
                Json(body),
            )
        };
        state
            .plugin_tab_presence
            .renew("lease", "graph", feature)
            .unwrap();
        set(waiting("3")).await.unwrap();

        plugin_tab_close_indicators_handler(State(state.clone()), Path(("graph".into(), feature)))
            .await
            .unwrap();
        let refused = set(waiting("3")).await.unwrap_err();
        assert_eq!(error_code(&refused), "PLUGIN_TAB_CLOSED");
        assert!(indicators::list(&state.read_pool).await.unwrap().is_empty());
        // Clearing what is already gone is no error.
        set(Default::default()).await.unwrap();
    }

    #[tokio::test]
    async fn a_page_has_no_row_to_show_one_on() {
        let (state, ..) = state().await;
        write_tab("graph", serde_json::json!({}));
        let page = principal(Place::Page, false).await;
        let refused =
            plugin_tab_self_set_indicators_handler(State(state), page, Json(waiting("3")))
                .await
                .unwrap_err();
        assert_eq!(error_code(&refused), "PLUGIN_BINDING_DENIED");
    }
}
