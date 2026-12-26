//! What the rest of the service does for the mesh, which knows neither the
//! schedules nor the routes served to other devices.

use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;

use crate::app_state::AppState;
use crate::domain::mesh::host::{LaunchOutcome, MeshHost, ScheduledLaunch};
use crate::domain::mesh::state::MeshContext;
use crate::domain::schedules::machine_target;
use crate::error::AppError;
use crate::shared::security::RemoteContext;

impl AppState {
    /// The mesh, with this service around it.
    pub fn mesh_context(&self) -> MeshContext {
        MeshContext::new(self.mesh.clone(), Arc::new(self.clone()))
    }
}

#[async_trait]
impl MeshHost for AppState {
    fn remote_router(&self, renderer_dir: &Path, context: RemoteContext) -> axum::Router {
        crate::api::build_remote_router(self.clone(), renderer_dir, context)
    }

    async fn scheduled_launch_ended(
        &self,
        launch: ScheduledLaunch<'_>,
        outcome: LaunchOutcome,
    ) -> Result<(), AppError> {
        machine_target::launch_ended(self, launch, outcome).await
    }

    async fn pause_schedules_on(&self, node_id: &str) -> Result<(), AppError> {
        machine_target::pause_for_unpaired(self, node_id).await
    }
}
