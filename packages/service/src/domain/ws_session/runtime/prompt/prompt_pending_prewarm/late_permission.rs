//! The permission handler a prewarmed runtime starts with. The conversation's
//! real handler (bound to the prompt's sender and permission waiters) only
//! exists once a prompt is sent, so it is handed over on adoption.

use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use tracing::warn;

use crate::domain::agents::adapter::{
    RuntimeToolPermissionHandler, RuntimeToolPermissionRequest, RuntimeToolPermissionResult,
};

#[derive(Default)]
pub(super) struct LatePermissionHandler {
    inner: RwLock<Option<Arc<dyn RuntimeToolPermissionHandler>>>,
}

impl LatePermissionHandler {
    /// Route every later request to `handler`.
    pub(super) fn adopt(&self, handler: Option<Arc<dyn RuntimeToolPermissionHandler>>) {
        match self.inner.write() {
            Ok(mut inner) => *inner = handler,
            Err(poisoned) => *poisoned.into_inner() = handler,
        }
    }

    fn current(&self) -> Option<Arc<dyn RuntimeToolPermissionHandler>> {
        match self.inner.read() {
            Ok(inner) => inner.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }
}

#[async_trait]
impl RuntimeToolPermissionHandler for LatePermissionHandler {
    async fn can_use_tool(
        &self,
        request: RuntimeToolPermissionRequest,
    ) -> RuntimeToolPermissionResult {
        if let Some(handler) = self.current() {
            return handler.can_use_tool(request).await;
        }
        // No prompt was sent, so nothing can have asked for a tool.
        warn!(tool = %request.tool_name, "prewarmed runtime asked for a tool before its first prompt");
        RuntimeToolPermissionResult::Deny {
            message: "This conversation has not started yet.".to_string(),
            interrupt: Some(true),
            tool_use_id: Some(request.tool_use_id),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use async_trait::async_trait;
    use serde_json::json;

    use super::LatePermissionHandler;
    use crate::domain::agents::adapter::{
        RuntimeToolPermissionHandler, RuntimeToolPermissionRequest, RuntimeToolPermissionResult,
    };

    struct AllowAll;

    #[async_trait]
    impl RuntimeToolPermissionHandler for AllowAll {
        async fn can_use_tool(
            &self,
            request: RuntimeToolPermissionRequest,
        ) -> RuntimeToolPermissionResult {
            RuntimeToolPermissionResult::Allow {
                updated_input: request.input,
                updated_permissions: None,
                tool_use_id: Some(request.tool_use_id),
            }
        }
    }

    fn request() -> RuntimeToolPermissionRequest {
        RuntimeToolPermissionRequest {
            tool_name: "Bash".to_string(),
            tool_use_id: "toolu_1".to_string(),
            input: json!({"command": "ls"}),
            permission_updates: Vec::new(),
            blocked_path: None,
            decision_reason: None,
        }
    }

    #[tokio::test]
    async fn requests_are_denied_until_the_prompt_handler_is_adopted() {
        let handler = LatePermissionHandler::default();
        assert!(matches!(
            handler.can_use_tool(request()).await,
            RuntimeToolPermissionResult::Deny { .. }
        ));
        handler.adopt(Some(Arc::new(AllowAll)));
        assert!(matches!(
            handler.can_use_tool(request()).await,
            RuntimeToolPermissionResult::Allow { .. }
        ));
    }
}
