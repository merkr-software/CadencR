//! MCP server statuses, as `mcpServerStatus/list` reports them.

use serde_json::{json, Value};

use crate::client::CodexAppServerClient;
use crate::error::SdkError;
use crate::protocol::mcp_server_status_list_params;
use crate::types::{parse_mcp_server_status_list, CodexMcpServerStatus};

impl CodexAppServerClient {
    pub async fn mcp_server_status_list(&self, thread_id: Option<&str>) -> Result<Value, SdkError> {
        let mut cursor = Value::Null;
        let mut data = Vec::new();
        loop {
            let result = self
                .request(
                    "mcpServerStatus/list",
                    mcp_server_status_list_params(cursor, thread_id),
                )
                .await?;
            data.extend(
                result
                    .get("data")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .cloned(),
            );
            cursor = result.get("nextCursor").cloned().unwrap_or(Value::Null);
            if cursor.is_null() {
                break;
            }
        }
        Ok(json!({ "data": data }))
    }

    /// `thread_id`'s servers; without it, only those of the config files.
    pub async fn available_mcp_servers(
        &self,
        thread_id: Option<&str>,
    ) -> Result<Vec<CodexMcpServerStatus>, SdkError> {
        let response = self.mcp_server_status_list(thread_id).await?;
        Ok(parse_mcp_server_status_list(&response))
    }
}
