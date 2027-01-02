//! File watchers and process-lifetime background tasks, started once the
//! shared state exists and before the listener accepts clients.

use std::path::Path;

use tracing::info;

use crate::app_state::AppState;
use crate::{domain, shared};

pub(super) fn start_watchers(state: &AppState, settings_dir: &Path) {
    // Watch the settings dir so external edits to the JSON files push a
    // live refresh to connected clients.
    domain::settings_store::watcher::start(settings_dir);

    // Same idea for user themes: editing `theme.json` in your own editor
    // re-injects the tokens live, with no reload.
    domain::themes::watcher::start(
        &domain::themes::paths::themes_dir(),
        state.plugins.theme_events_tx.clone(),
    );

    domain::plugin_tabs::watcher::start(
        &domain::plugin_tabs::paths::tabs_dir(),
        state.plugins.tab_events_tx.clone(),
    );
    // The parts of plugins being built here reload like the tabs and themes
    // they are.
    domain::plugin_bundles::watcher::start(
        &domain::plugin_bundles::members::bundles_dir(),
        state.plugins.tab_events_tx.clone(),
        state.plugins.theme_events_tx.clone(),
    );
    // Permission changes and revocations revoke live grants (blocked: backends stop first).
    tokio::spawn(domain::plugin_tabs::grants::revoke_on_manifest_change(
        state.plugins.grants.clone(),
        state.plugins.backends.clone(),
        state.plugins.tab_events_tx.subscribe(),
    ));
    // A plugin turned off, blocked or removed leaves no indicator in the sidebar.
    tokio::spawn(domain::plugin_tabs::indicators::follow_plugins(
        state.write_pool.clone(),
        state.plugins.indicator_events_tx.clone(),
        state.plugins.tab_events_tx.subscribe(),
    ));
    state.plugins.backends.spawn_reaper(&state.plugins.presence);

    // A theme is built in a project named after it, and renaming a theme
    // is editing its file — so the same event that reloads the theme
    // renames the project in the sidebar.
    tokio::spawn(domain::themes::workspace::watch_renames(
        state.write_pool.clone(),
        state.plugins.theme_events_tx.subscribe(),
        state.plugins.theme_events_tx.clone(),
    ));

    // Watch alacritty.toml so external edits push a live refresh to
    // connected clients, the same way the settings watcher above does
    // for the settings directory.
    domain::terminal::alacritty_config::start_watcher(
        state.terminal.alacritty_config_events_tx.clone(),
    );
}

pub(super) async fn spawn_background_work(state: &AppState) -> anyhow::Result<()> {
    // Background Web Push dispatcher: turns agent finished / needs-input
    // transitions into native push for backgrounded remote PWAs. Cheap
    // when no subscriptions exist; runs for the process lifetime.
    tokio::spawn(domain::push::dispatcher::run(state.clone()));
    tokio::spawn(domain::push::dispatcher::run_pr_autopilot(state.clone()));
    // Push user-selected CLI binary paths into the SDK overrides
    // BEFORE the warmup runs — the opencode warmup spawns the server
    // process, which needs to honor the override on first launch.
    domain::agents::apply_binary_overrides_from_settings();
    domain::agents::spawn_runtime_startup_warmups();
    state.agents.provider_updates.spawn_periodic_checks();
    domain::agents::providers::installed::managed::service::spawn_startup_blocklist_refresh();

    reconcile_orphaned_runs(state).await;
    domain::ws_session::runtime::prompt::prewarm_on_service_start(state.read_pool.clone());

    // Background dispatcher for user schedules (one poll loop for the
    // process lifetime; survives client disconnects).
    domain::schedules::scheduler::spawn(state.schedules_context());
    domain::restart_continuations::spawn_startup_pass(state.conversations_context());
    // Agents looking after pull requests: after the pass above, which says
    // whose turn is about to resume.
    domain::pr_autopilot::spawn(state.schedules_context());
    domain::features::archive_cleanup::runner::recover_at_startup(&state.projects_context())
        .await?;
    domain::prompt_queue::sweep::spawn(state.conversations_context());
    domain::features::provisional::cleanup::spawn_sweeps(state.projects_context());
    // Detect Git once, off the runtime: version-gated Git flows read
    // the cached result, and an old Git is logged here once.
    tokio::task::spawn_blocking(shared::git_cli::version::detect);
    domain::git::forge::spawn(state.git.clone());
    domain::mesh::spawn_startup_probe(&state.mesh);
    // Delivers launches queued here for other machines once they are online.
    domain::mesh::launch_queue::worker::spawn(&state.mesh_context());
    // Closes the mesh gate before the remote listener is restored: devices
    // and peers are served once peers' revocations are in.
    domain::mesh::sync_runner::spawn(&state.mesh_context());
    // Prompts other machines sent that a stop left before reaching the agent
    // here: handed over when they never began, or reported failed to the
    // machine waiting for them (after `recover_orphaned_claims`).
    match domain::mcp::control::mesh_follow::recover_peer_deliveries(&state.mcp_control_context())
        .await
    {
        Ok(0) => {}
        Ok(settled) => tracing::info!(settled, "settled prompts from other machines cut by a stop"),
        Err(error) => {
            tracing::error!("could not settle prompts from other machines cut by a stop: {error}")
        }
    }
    match domain::mcp::control::reply_wait::recover_stops(&state.mcp_control_context()).await {
        Ok(0) => {}
        Ok(reported) => tracing::info!(reported, "reported children stopped before a restart"),
        Err(error) => {
            tracing::error!("could not report children stopped before a restart: {error}")
        }
    }
    // Conversations here following one on another machine pick up where
    // they were: what they already delivered is recorded.
    match domain::mcp::control::mesh_follow::resume_all(&state.mcp_control_context()).await {
        Ok(0) => {}
        Ok(resumed) => tracing::info!(resumed, "resumed following conversations on other machines"),
        Err(error) => {
            tracing::error!("could not resume following conversations on other machines: {error}")
        }
    }
    domain::session_status::turn_branches::spawn(state.conversations_context());
    // Fill and refresh each project's git origin (its identity across
    // machines): one `git config` per project, after the listener is up.
    domain::projects::origin::spawn_startup_backfill(state.write_pool.clone());
    tokio::spawn(async {
        match domain::projects::clone::sweep_stale_staging().await {
            Ok(0) => {}
            Ok(removed) => tracing::info!(removed, "removed staging folders of interrupted clones"),
            Err(error) => tracing::warn!("could not sweep interrupted clones: {error}"),
        }
    });
    Ok(())
}

async fn reconcile_orphaned_runs(state: &AppState) {
    // Reconcile custom-action runs orphaned by the previous exit: their
    // processes died with the old service instance, so finalize them
    // instead of leaving the UI stuck "running" and unable to re-run.
    match domain::custom_actions::repository::fail_orphaned_runs(&state.write_pool).await {
        Ok(n) if n > 0 => info!(count = n, "reconciled orphaned custom action runs"),
        Ok(_) => {}
        Err(e) => tracing::warn!("failed to reconcile orphaned custom action runs: {e}"),
    }
    // Same for sub-agents: none outlives the service that ran it.
    domain::subagents::stop_runs_orphaned_by_restart(&state.write_pool).await;
    // Merges the last service left landing, before any agent turn resumes
    // and could start landing again.
    if let Err(e) =
        domain::mcp::control::merge_follow::recover_at_startup(&state.mcp_control_context()).await
    {
        tracing::error!("failed to settle merge follows interrupted by the last shutdown: {e}");
    }
}
