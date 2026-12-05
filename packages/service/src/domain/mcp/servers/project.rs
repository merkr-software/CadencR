use std::future::Future;
use std::sync::Arc;

use rmcp::{
    handler::server::ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, ErrorData, ListToolsResult,
        PaginatedRequestParams, ServerConfig,
    },
    service::{RequestContext, RoleServer},
};

use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::tools::project::run_project_tool;

use super::project_schema::tools;
use super::server_info;

pub struct ProjectServer {
    ctx: Arc<McpContext>,
}

impl ProjectServer {
    pub fn new(ctx: Arc<McpContext>) -> Self {
        Self { ctx }
    }
}

impl ServerHandler for ProjectServer {
    fn get_info(&self) -> ServerConfig {
        server_info("cadencr-project")
    }

    fn supported_protocol_versions(
        &self,
    ) -> std::borrow::Cow<'static, [rmcp::model::ProtocolVersion]> {
        super::supported_protocol_versions()
    }

    fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> impl Future<Output = Result<ListToolsResult, ErrorData>> + Send + '_ {
        std::future::ready(Ok(super::tool_list_result(&self.ctx, tools())))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = super::normalize_tool_args(request.arguments);
        Ok(
            run_project_tool(request.name.as_ref(), args, self.ctx.clone())
                .await
                .into(),
        )
    }
}
