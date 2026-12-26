//! The socket and what its `app` subscriptions send, over the state of a
//! running service.
//!
//! Exception to the inline-rust-tests rule: they drive several files of this
//! module at once, and fit in none of them.

mod events;
mod file_watcher;
mod git_checkout;
mod socket;

use axum::extract::ws::Message;
use serde_json::Value;
use tokio::sync::mpsc;

use super::events::handle_app_action;
use crate::app_state::AppState;
use crate::domain::ws_session::handler::WsSender;
use crate::domain::ws_session::protocol::WsEnvelope;

/// A service with one project and its conversations 1 and 2.
async fn app_state() -> AppState {
    let pool = crate::shared::test_db::migrated_pool().await;
    sqlx::raw_sql(
        "INSERT INTO projects (id, name, path) VALUES (1, 'Project', '/tmp/app-socket');
         INSERT INTO features (id, project_id, title) VALUES (1, 1, 'First'), (2, 1, 'Second');",
    )
    .execute(&pool)
    .await
    .unwrap();
    AppState::with_pool(pool)
}
