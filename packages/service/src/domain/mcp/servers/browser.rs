use std::future::Future;
use std::sync::Arc;

use rmcp::{
    handler::server::ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
        ListToolsResult, PaginatedRequestParams, ServerConfig, Tool,
    },
    service::{RequestContext, RoleServer},
};
use serde_json::json;

use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::tools::{
    browser::{
        external_open_url_allowed, open_url_allowed, BROWSER_OPEN_EXTERNAL_URL, BROWSER_TOOL_NAMES,
    },
    browser_bridge::{BrowserBridgeClient, BrowserBridgeRequest, BrowserBridgeResponse},
    helpers::{error_result, pinned_feature_id, text_result},
};

use super::server_info;

pub struct BrowserServer {
    ctx: Arc<McpContext>,
}

impl BrowserServer {
    pub fn new(ctx: Arc<McpContext>) -> Self {
        Self { ctx }
    }
}

fn make_tool(name: &'static str, description: &'static str, schema: serde_json::Value) -> Tool {
    let obj: serde_json::Map<String, serde_json::Value> =
        serde_json::from_value(schema).expect("schema must be an object");
    Tool::new(name, description, obj)
}

fn tools() -> Vec<Tool> {
    // Workspace/session tools are intentionally not exposed by
    // `cadencr-browser`. `list_conversations` and `read_conversation` will be
    // used later by a dedicated `cadencr-workspace` MCP server.
    BROWSER_TOOL_NAMES.into_iter().map(browser_tool).collect()
}

fn browser_tool(name: &'static str) -> Tool {
    make_tool(name, tool_description(name), tool_schema(name))
}

fn tool_description(name: &str) -> &'static str {
    match name {
        "browser_list_tabs" => "List this feature's Browser tabs: id, privacy mode, load state, and whether agent access needs user approval (then only the origin shows; approved tabs show title and URL).",
        "browser_open_url" => "Reuse the active Browser tab (or tab_id) to open a loopback http/https URL. Reusing an unshared user tab asks for approval in the Browser panel; new_tab:true opens a separate agent tab instead. Waits for the load and returns the final URL and title. Local files and Cadencr itself are blocked.",
        "browser_open_external_url" => "Reuse the active Browser tab (or tab_id) to open any external http/https website; use browser_open_url for localhost. Reusing an unshared user tab asks for approval in the Browser panel; new_tab:true opens a separate agent tab instead. Asks permission per your permission mode, for the requested origin only (not redirects to other origins); the opened tab is then fully automatable. Local files and Cadencr itself are blocked.",
        "browser_get_console" => "Recent console entries of the tab, newest last.",
        "browser_get_network" => "Recent network requests of the tab, newest last.",
        "browser_get_snapshot" => "Preferred way to read the page: a compact accessibility outline where each interactive element has a [ref] (e1, e2, …) for browser_click/browser_fill/browser_hover/browser_screenshot. Output past max_length is cut and flagged truncated. Refs reset on navigation and on every snapshot: re-snapshot after the page changes.",
        "browser_screenshot" => "PNG screenshot of the tab, or of one element (ref or selector) or clip region; the region flashes in the tab.",
        "browser_click" => "Click an element by ref or selector (preferred: scrolled into view and flashed), else at viewport x/y. Localhost or approved external tabs.",
        "browser_fill" => "Set an input, textarea, select or contenteditable value by ref or selector, firing input/change events. Localhost or approved external tabs.",
        "browser_hover" => "Hover an element by ref or selector to reveal menus, tooltips or dropdowns. Localhost or approved external tabs.",
        "browser_type" => "Insert text into the focused element; prefer browser_fill for form fields. Localhost or approved external tabs.",
        "browser_keypress" => "Press one key. Localhost or approved external tabs.",
        "browser_wait_for" => "Wait until selector matches or text is visible; returns whether and when. Use it to confirm an action instead of polling screenshots.",
        "browser_evaluate" => "Run JavaScript in the tab and return the last expression's value. Needs provider approval and a localhost or approved external tab; Cadencr origins and local files are blocked.",
        "browser_select_element_context" => "Ask the user to click an element in the Browser tab; returns its selector candidates, attributes, computed styles, a screenshot and diagnostics.",
        _ => "Control or inspect the Cadencr Browser workspace tab.",
    }
}

fn tab_id_prop() -> serde_json::Value {
    json!({ "type": "string", "description": "Tab id (default: active tab)." })
}

fn new_tab_prop() -> serde_json::Value {
    json!({
        "type": "boolean",
        "description": "Open a separate tab instead of reusing the active tab (keep reuse for linear workflows)."
    })
}

fn tool_schema(name: &str) -> serde_json::Value {
    read_tool_schema(name).unwrap_or_else(|| action_tool_schema(name))
}

fn read_tool_schema(name: &str) -> Option<serde_json::Value> {
    let schema = match name {
        "browser_list_tabs" => json!({
            "type": "object",
            "properties": {},
        }),
        "browser_open_url" => json!({
            "type": "object",
            "properties": {
                "url": { "type": "string", "description": "Loopback URL, e.g. http://localhost:3000." },
                "tab_id": tab_id_prop(),
                "new_tab": new_tab_prop(),
            },
            "required": ["url"],
        }),
        "browser_open_external_url" => json!({
            "type": "object",
            "properties": {
                "url": { "type": "string", "description": "Website URL, e.g. https://example.com." },
                "tab_id": tab_id_prop(),
                "new_tab": new_tab_prop(),
            },
            "required": ["url"],
        }),
        "browser_get_snapshot" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "format": { "type": "string", "enum": ["outline", "html"], "description": "outline (default, with refs) or html (raw outerHTML)." },
                "selector": { "type": "string", "description": "CSS selector scoping the snapshot to one subtree." },
                "max_length": { "type": "number", "description": "Maximum characters (default 40000 outline, 500000 html)." },
            },
        }),
        "browser_screenshot" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "ref": { "type": "string", "description": "Element ref from browser_get_snapshot." },
                "selector": { "type": "string", "description": "CSS selector of the element." },
                "clip": {
                    "type": "object",
                    "description": "Region in CSS pixels.",
                    "properties": {
                        "x": { "type": "number" },
                        "y": { "type": "number" },
                        "width": { "type": "number" },
                        "height": { "type": "number" },
                    },
                    "required": ["x", "y", "width", "height"],
                },
            },
        }),
        "browser_get_console" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "level": { "type": "string", "description": "Only this level, e.g. error, warning." },
                "limit": { "type": "number", "description": "Maximum entries (default 50)." },
            },
        }),
        "browser_get_network" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "failed_only": { "type": "boolean", "description": "Only failed or 4xx/5xx requests." },
                "url_contains": { "type": "string", "description": "Only URLs containing this substring." },
                "include_headers": { "type": "boolean", "description": "Include headers." },
                "limit": { "type": "number", "description": "Maximum entries (default 50)." },
            },
        }),
        _ => return None,
    };
    Some(schema)
}

fn action_tool_schema(name: &str) -> serde_json::Value {
    match name {
        "browser_click" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "ref": { "type": "string", "description": "Element ref from browser_get_snapshot (preferred)." },
                "selector": { "type": "string", "description": "CSS selector." },
                "x": { "type": "number", "description": "Viewport x in CSS pixels, without ref/selector." },
                "y": { "type": "number", "description": "Viewport y in CSS pixels, without ref/selector." },
            },
        }),
        "browser_fill" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "ref": { "type": "string", "description": "Element ref from browser_get_snapshot (preferred)." },
                "selector": { "type": "string", "description": "CSS selector." },
                "value": { "type": "string", "description": "Value to set." },
            },
            "required": ["value"],
        }),
        "browser_hover" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "ref": { "type": "string", "description": "Element ref from browser_get_snapshot (preferred)." },
                "selector": { "type": "string", "description": "CSS selector." },
            },
        }),
        "browser_type" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "text": { "type": "string", "description": "Text to insert." },
            },
            "required": ["text"],
        }),
        "browser_keypress" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "key": { "type": "string", "description": "Key, e.g. Enter or Tab." },
            },
            "required": ["key"],
        }),
        "browser_wait_for" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "selector": { "type": "string", "description": "CSS selector to wait for." },
                "text": { "type": "string", "description": "Visible text to wait for." },
                "timeout_ms": { "type": "number", "description": "Timeout in ms (default 5000)." },
            },
        }),
        "browser_evaluate" => json!({
            "type": "object",
            "properties": {
                "tab_id": tab_id_prop(),
                "script": { "type": "string", "description": "JavaScript; the last expression's value is returned." },
            },
            "required": ["script"],
        }),
        _ => json!({
            "type": "object",
            "properties": { "tab_id": tab_id_prop() },
        }),
    }
}

fn bridge_result(response: BrowserBridgeResponse) -> CallToolResult {
    match response.image {
        // Never forward an empty image. An `input_image` with no base64 data is a
        // malformed data URI (`data:image/png;base64,`) that some models reject on
        // every subsequent turn, permanently wedging the conversation. The desktop
        // bridge already guards this, but enforce it at the MCP boundary too.
        Some(image) if !image.data.is_empty() => CallToolResult::success(vec![
            ContentBlock::image(image.data, image.mime_type),
            ContentBlock::text(response.text),
        ]),
        _ => text_result(&response.text),
    }
}

async fn run_browser_tool(name: &str, args: serde_json::Value, feature_id: i64) -> CallToolResult {
    if !BROWSER_TOOL_NAMES.contains(&name) {
        return error_result(&format!("Unknown tool: {name}"));
    }
    if name == "browser_open_url" || name == BROWSER_OPEN_EXTERNAL_URL {
        let Some(url) = args["url"].as_str() else {
            return error_result("Missing required parameter: url");
        };
        // Both openers validate the target up front under different policies:
        // browser_open_url allows loopback web URLs, the external opener any web URL.
        // Desktop policy denies Cadencr origins and non-web inspection for both.
        let allowed = if name == BROWSER_OPEN_EXTERNAL_URL {
            external_open_url_allowed(url)
        } else {
            open_url_allowed(url)
        };
        if let Err(e) = allowed {
            return error_result(&e);
        }
    }
    let Some(client) = BrowserBridgeClient::from_env() else {
        return error_result("Browser MCP execution requires the desktop Browser bridge.");
    };
    match client
        .call(BrowserBridgeRequest::new(name, args, feature_id))
        .await
    {
        Ok(response) => bridge_result(response),
        Err(e) => error_result(&e),
    }
}

impl ServerHandler for BrowserServer {
    fn get_info(&self) -> ServerConfig {
        server_info("cadencr-browser")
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
        if let Err(e) = pinned_feature_id(&args, self.ctx.feature_id) {
            return Ok(error_result(&e).into());
        }
        Ok(
            run_browser_tool(request.name.as_ref(), args, self.ctx.feature_id)
                .await
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::{tool_description, tool_schema, BROWSER_OPEN_EXTERNAL_URL};

    #[test]
    fn list_tabs_schema_has_empty_properties_and_no_tab_id() {
        let schema = tool_schema("browser_list_tabs");
        assert_eq!(schema["type"], "object");
        let props = schema["properties"].as_object().expect("properties object");
        assert!(props.is_empty(), "unexpected properties: {props:?}");
        assert!(!props.contains_key("tab_id"));
    }

    #[test]
    fn open_url_schemas_expose_new_tab_flag() {
        for name in ["browser_open_url", BROWSER_OPEN_EXTERNAL_URL] {
            let schema = tool_schema(name);
            let new_tab = &schema["properties"]["new_tab"];

            assert_eq!(new_tab["type"], "boolean");
            assert!(new_tab["description"]
                .as_str()
                .unwrap()
                .contains("active tab"));
        }
    }

    #[test]
    fn open_url_descriptions_prefer_active_tab_reuse() {
        for name in ["browser_open_url", BROWSER_OPEN_EXTERNAL_URL] {
            let description = tool_description(name);

            assert!(description.contains("Reuse"));
            assert!(description.contains("new_tab"));
            assert!(description.contains("approval in the Browser panel"));
        }
        assert!(tool_description("browser_list_tabs").contains("approval"));
    }

    #[test]
    fn interaction_tool_descriptions_document_approved_external_tabs() {
        for name in [
            "browser_click",
            "browser_fill",
            "browser_hover",
            "browser_type",
            "browser_keypress",
        ] {
            let description = tool_description(name);
            assert!(
                description.contains("external tabs"),
                "{name}: {description}"
            );
            assert!(
                !description.contains("Requires the active tab to be localhost."),
                "{name}: {description}"
            );
        }
    }
}
