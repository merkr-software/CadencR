use serde_json::{json, Value};

use crate::error::SdkError;
use crate::types::AppServerEvent;

pub(crate) enum InboundMessage {
    Event(AppServerEvent),
    Response {
        id: u64,
        result: Result<Value, SdkError>,
    },
    Ignore,
}

pub(crate) fn app_server_args(enable_features: &[String]) -> Vec<String> {
    let mut args = vec!["app-server".to_string()];
    for feature in enable_features {
        args.push("--enable".to_string());
        args.push(feature.clone());
    }
    args
}

/// `thread_id` lists that thread's servers (those its `thread/start` config
/// added included) over its own MCP connections; without it, only the servers
/// of the configuration files are listed.
pub(crate) fn mcp_server_status_list_params(cursor: Value, thread_id: Option<&str>) -> Value {
    let mut params = json!({
        "cursor": cursor,
        "limit": 100,
        "detail": "toolsAndAuthOnly",
    });
    if let Some(thread_id) = thread_id {
        params["threadId"] = json!(thread_id);
    }
    params
}

pub(crate) fn decode_inbound_message(mut message: Value) -> InboundMessage {
    let Some(object) = message.as_object_mut() else {
        return InboundMessage::Ignore;
    };
    if let Some(Value::String(method)) = object.remove("method") {
        let params = object.remove("params").unwrap_or(Value::Null);
        return if let Some(id) = object.remove("id").filter(|id| !id.is_null()) {
            InboundMessage::Event(AppServerEvent::ServerRequest { id, method, params })
        } else {
            InboundMessage::Event(AppServerEvent::Notification { method, params })
        };
    }

    let Some(id) = object.get("id").and_then(Value::as_u64) else {
        return InboundMessage::Ignore;
    };

    let result = if let Some(error) = object.remove("error") {
        Err(SdkError::Rpc {
            code: error.get("code").and_then(Value::as_i64).unwrap_or(-32000),
            message: error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown app-server error")
                .to_string(),
        })
    } else {
        Ok(object.remove("result").unwrap_or(Value::Null))
    };
    InboundMessage::Response { id, result }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        app_server_args, decode_inbound_message, mcp_server_status_list_params, InboundMessage,
    };
    use crate::types::AppServerEvent;

    #[test]
    fn null_id_message_is_a_notification_not_server_request() {
        let InboundMessage::Event(AppServerEvent::Notification { method, params }) =
            decode_inbound_message(
                json!({ "id": null, "method": "turn/started", "params": { "ok": true } }),
            )
        else {
            panic!("expected notification");
        };
        assert_eq!(method, "turn/started");
        assert_eq!(params, json!({ "ok": true }));
    }

    #[test]
    fn mcp_status_params_request_tools_auth_detail_and_cursor() {
        assert_eq!(
            mcp_server_status_list_params(json!("next"), None),
            json!({
                "cursor": "next",
                "limit": 100,
                "detail": "toolsAndAuthOnly",
            })
        );
        assert_eq!(
            mcp_server_status_list_params(serde_json::Value::Null, Some("thread-1")),
            json!({
                "cursor": null,
                "limit": 100,
                "detail": "toolsAndAuthOnly",
                "threadId": "thread-1",
            })
        );
    }

    #[test]
    fn app_server_args_include_feature_flags() {
        assert_eq!(
            app_server_args(&["alpha".to_string(), "beta".to_string()]),
            vec!["app-server", "--enable", "alpha", "--enable", "beta"]
        );
    }

    #[test]
    fn rpc_error_message_decodes_to_response_error() {
        let InboundMessage::Response { id, result } = decode_inbound_message(json!({
            "id": 12,
            "error": { "code": -32001, "message": "nope" }
        })) else {
            panic!("expected response");
        };
        assert_eq!(id, 12);
        let error = result.expect_err("error result");
        assert!(error.to_string().contains("nope"));
    }
}
