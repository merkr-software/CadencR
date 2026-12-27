use super::resolved_mcp::ResolvedServers;

/// Only a resolved inventory can be submitted to the host for approval.
pub(super) fn foreign_server_names(resolved: ResolvedServers) -> Option<Vec<String>> {
    let configured = match resolved {
        Ok(configured) => configured,
        Err(error) => {
            tracing::warn!(
                %error,
                "could not read OpenCode's resolved MCP config; Cadencr browser tools will ask for permission"
            );
            return None;
        }
    };
    (crate::host::host().foreign_servers)(
        configured
            .iter()
            .map(|server| server.name.clone())
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use opencode_sdk_rs::OpenCodeMcpServerStatus;
    use std::sync::Arc;

    #[test]
    fn only_a_resolved_inventory_reaches_the_host_with_all_its_names() {
        let names = ["external", "cadencr-browser"];
        let servers = names.map(|name| OpenCodeMcpServerStatus {
            name: name.into(),
            status: "unknown".into(),
        });
        assert_eq!(
            super::foreign_server_names(Ok(Arc::new(servers.into()))).unwrap(),
            names
        );
        assert_eq!(
            super::foreign_server_names(Ok(Arc::default())),
            Some(vec![])
        );
    }

    #[test]
    fn an_unreadable_config_does_not_report_an_empty_inventory() {
        assert!(super::foreign_server_names(Err("invalid config".to_owned())).is_none());
    }
}
