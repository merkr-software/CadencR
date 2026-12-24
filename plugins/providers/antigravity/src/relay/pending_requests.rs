//! Host requests `agy` has not answered yet. When `agy` dies, each gets a
//! JSON-RPC error instead of waiting forever for a reply that cannot come.

use std::collections::HashMap;

use serde_json::{json, Value};

/// JSON-RPC "internal error".
pub(super) const INTERNAL_ERROR: i64 = -32603;

#[derive(Default)]
pub(super) struct PendingRequests {
    /// Keyed by the id's JSON text: ids may be numbers or strings.
    ids: HashMap<String, Value>,
}

impl PendingRequests {
    /// A host request (it has a method and an id) now waits on `agy`.
    pub(super) fn observe_host(&mut self, message: &Value) {
        if message.get("method").is_none() {
            return;
        }
        if let Some(id) = message.get("id").filter(|id| !id.is_null()) {
            self.ids.insert(id.to_string(), id.clone());
        }
    }

    /// `agy` answered a host request.
    pub(super) fn observe_agent(&mut self, message: &Value) {
        if message.get("method").is_some() {
            return;
        }
        if let Some(id) = message.get("id") {
            self.ids.remove(&id.to_string());
        }
    }

    /// One error reply per unanswered host request, in no particular order.
    pub(super) fn fail_all(&mut self, message: &str) -> Vec<Value> {
        self.ids
            .drain()
            .map(|(_, id)| {
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {"code": INTERNAL_ERROR, "message": message},
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unanswered_host_requests_fail_when_agy_exits() {
        let mut pending = PendingRequests::default();
        pending.observe_host(&json!({"jsonrpc":"2.0","id":1,"method":"initialize"}));
        pending.observe_host(&json!({"jsonrpc":"2.0","id":"p-2","method":"session/prompt"}));
        pending.observe_host(&json!({"jsonrpc":"2.0","method":"session/cancel"}));
        // The host's reply to an agent request is not a pending request.
        pending.observe_host(&json!({"jsonrpc":"2.0","id":9,"result":{}}));
        pending.observe_agent(&json!({"jsonrpc":"2.0","id":1,"result":{}}));
        // An agent request reusing a host id does not answer it.
        pending.observe_agent(&json!({"jsonrpc":"2.0","id":"p-2","method":"fs/read"}));

        let replies = pending.fail_all("Antigravity CLI exited");
        assert_eq!(
            replies,
            vec![json!({
                "jsonrpc":"2.0",
                "id":"p-2",
                "error":{"code":-32603,"message":"Antigravity CLI exited"},
            })]
        );
        assert!(pending.fail_all("again").is_empty());
    }
}
