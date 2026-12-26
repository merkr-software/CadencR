//! Explicit marketplace mutations, broadcast through the existing reconciliation event.
use super::{
    managed::{self, InstallLspRequest, LspCatalogResponse, RemoveLspRequest},
    routes::ListServersResponse,
};
use crate::{domain::settings_store, error::AppError};
use axum::{extract::Query, Json};
use serde::Deserialize;
use utoipa::IntoParams;
#[derive(Deserialize, IntoParams)]
pub struct CatalogParams {
    #[serde(default)]
    pub refresh: bool,
}
#[utoipa::path(get,path="/api/lsp/catalog",params(CatalogParams),responses((status=200,body=LspCatalogResponse)))]
pub async fn lsp_catalog_handler(Query(params): Query<CatalogParams>) -> Json<LspCatalogResponse> {
    Json(managed::catalog(params.refresh).await)
}
#[utoipa::path(post,path="/api/lsp/install",request_body=InstallLspRequest,responses((status=200,body=ListServersResponse)))]
pub async fn install_lsp_handler(
    Json(body): Json<InstallLspRequest>,
) -> Result<Json<ListServersResponse>, AppError> {
    tokio::spawn(async move {
        managed::install(body, false).await?;
        changed();
        Ok::<_, AppError>(())
    })
    .await
    .map_err(managed::invalid)??;
    super::routes::list_servers_handler().await
}
#[utoipa::path(post,path="/api/lsp/update",request_body=InstallLspRequest,responses((status=200,body=ListServersResponse)))]
pub async fn update_lsp_handler(
    Json(body): Json<InstallLspRequest>,
) -> Result<Json<ListServersResponse>, AppError> {
    tokio::spawn(async move {
        managed::install(body, true).await?;
        changed();
        Ok::<_, AppError>(())
    })
    .await
    .map_err(managed::invalid)??;
    super::routes::list_servers_handler().await
}
#[utoipa::path(post,path="/api/lsp/remove",request_body=RemoveLspRequest,responses((status=200,body=ListServersResponse)))]
pub async fn remove_lsp_handler(
    Json(body): Json<RemoveLspRequest>,
) -> Result<Json<ListServersResponse>, AppError> {
    tokio::spawn(async move {
        managed::remove(body.lsp_id).await?;
        changed();
        Ok::<_, AppError>(())
    })
    .await
    .map_err(managed::invalid)??;
    super::routes::list_servers_handler().await
}
/// Clients re-fetch the servers with the settings that select them.
fn changed() {
    settings_store::announce_change("lsp-marketplace");
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn a_changed_install_is_a_settings_change() {
        let mut changes = crate::domain::settings_store::subscribe_changes();
        super::changed();
        // Other tests of the process may announce theirs meanwhile.
        while changes.recv().await.unwrap().file != "lsp-marketplace" {}
    }
}
