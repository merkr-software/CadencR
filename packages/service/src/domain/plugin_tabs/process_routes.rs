//! Routes of a page's long-running commands (`docs/CUSTOM_TABS.md` §11.5): the
//! page starts, lists and stops its own (plugin token), and the user sees and
//! stops them from the page's title bar (main token).

use axum::extract::{Json, Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::Router;

use super::activity::PluginTabExecRecord;
use super::exec::{check_args, declared, denied, locate, now, refused};
use super::plugin_routes::granted_manifest;
use super::principal::PluginPrincipal;
use super::processes::models::{PluginPageProcess, PluginPageProcessEnd, PluginPageProcessRequest};
use super::processes::CommandLine;
use crate::app_state::AppState;
use crate::error::AppError;
use cadencr_plugin_core::tab::TabManifest;

pub fn plugin_page_process_router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/plugin-tabs/self/processes",
            get(plugin_page_self_processes_handler).post(plugin_page_start_process_handler),
        )
        .route(
            "/api/plugin-tabs/self/processes/{process_id}",
            delete(plugin_page_self_stop_process_handler),
        )
        .route(
            "/api/plugin-tabs/{id}/processes",
            get(plugin_page_processes_handler),
        )
        .route(
            "/api/plugin-tabs/{id}/processes/{process_id}",
            delete(plugin_page_stop_process_handler),
        )
}

/// Start one of the page's `long_running` commands and leave it running (plugin
/// token). 403 `PLUGIN_EXEC_DENIED` for a program, arguments or a lifetime the
/// manifest does not declare, 422 `PLUGIN_EXEC_NOT_FOUND`, 429
/// `PLUGIN_EXEC_BUSY`, 502 `PLUGIN_EXEC_FAILED`.
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/self/processes",
    request_body = PluginPageProcessRequest,
    responses((status = 200, body = PluginPageProcess))
)]
pub async fn plugin_page_start_process_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
    Json(body): Json<PluginPageProcessRequest>,
) -> Result<Json<PluginPageProcess>, AppError> {
    let manifest = granted_manifest(&state, &principal).await?;
    Ok(Json(launch(&state, &principal, &manifest, body).await?))
}

/// The page's processes, running and recently ended, newest first (plugin token).
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/self/processes",
    responses((status = 200, body = Vec<PluginPageProcess>))
)]
pub async fn plugin_page_self_processes_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
) -> Result<Json<Vec<PluginPageProcess>>, AppError> {
    Ok(Json(state.plugin_page_processes.list(&principal.plugin_id)))
}

/// Stop one of the page's processes; answers once it is gone (plugin token).
#[utoipa::path(
    delete,
    path = "/api/plugin-tabs/self/processes/{process_id}",
    params(("process_id" = String, Path,)),
    responses((status = 204))
)]
pub async fn plugin_page_self_stop_process_handler(
    State(state): State<AppState>,
    principal: PluginPrincipal,
    Path(process_id): Path<String>,
) -> Result<StatusCode, AppError> {
    stop(
        &state,
        &principal.plugin_id,
        &process_id,
        PluginPageProcessEnd::StoppedByPage,
    )
    .await
}

/// What the page keeps running, and what recently ended, newest first.
#[utoipa::path(
    get,
    path = "/api/plugin-tabs/{id}/processes",
    params(("id" = String, Path,)),
    responses((status = 200, body = Vec<PluginPageProcess>))
)]
pub async fn plugin_page_processes_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<Vec<PluginPageProcess>> {
    Json(state.plugin_page_processes.list(&id))
}

/// Stop one of the page's processes; answers once it is gone.
#[utoipa::path(
    delete,
    path = "/api/plugin-tabs/{id}/processes/{process_id}",
    params(("id" = String, Path,), ("process_id" = String, Path,)),
    responses((status = 204))
)]
pub async fn plugin_page_stop_process_handler(
    State(state): State<AppState>,
    Path((id, process_id)): Path<(String, String)>,
) -> Result<StatusCode, AppError> {
    stop(
        &state,
        &id,
        &process_id,
        PluginPageProcessEnd::StoppedByUser,
    )
    .await
}

async fn stop(
    state: &AppState,
    plugin_id: &str,
    process_id: &str,
    reason: PluginPageProcessEnd,
) -> Result<StatusCode, AppError> {
    state
        .plugin_page_processes
        .stop(plugin_id, process_id, reason)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Start `request` for the page behind `principal` and leave it running. A
/// refusal is recorded in the page's activity; what runs is in its list.
async fn launch(
    state: &AppState,
    principal: &PluginPrincipal,
    manifest: &TabManifest,
    request: PluginPageProcessRequest,
) -> Result<PluginPageProcess, AppError> {
    let PluginPageProcessRequest { program, args } = request;
    let outcome = async {
        let command = declared(manifest, &program, &args).map_err(refused)?;
        if !command.long_running {
            return Err(refused(denied(format!(
                "`{program}` is not `long_running` in tab.json; run it with exec.run"
            ))));
        }
        check_args(&args).map_err(refused)?;
        let (executable, cwd) = locate(&state.read_pool, principal, &program)
            .await
            .map_err(refused)?;
        state.plugin_page_processes.start(
            &state.plugin_tab_grants,
            principal,
            CommandLine {
                program: program.clone(),
                args: args.clone(),
                executable,
                cwd,
            },
        )
    };
    outcome.await.map_err(|failure| {
        state.plugin_tab_activity.record(
            &principal.plugin_id,
            principal.place.feature_id(),
            PluginTabExecRecord {
                program: program.clone(),
                args: args.clone(),
                started_at: now(),
                duration_ms: 0,
                outcome: failure.outcome,
                exit_code: None,
                error: Some(failure.error.to_string()),
            },
        );
        failure.error
    })
}
