//! What a prewarmed runtime was started with, compared with what the first
//! prompt would spawn: any difference means the warm runtime is not that one.

use std::collections::BTreeMap;

use cadencr_agents::adapter::{RuntimeMcpServerConfig, RuntimeSpawnConfig};

/// A stable rendering of every spawn input (maps sorted). The permission
/// handler counts only by its presence: the prompt's handler is swapped in
/// when the warm runtime is adopted. Destructured without `..`, so a new
/// spawn input fails to compile until it is part of the fingerprint.
pub(super) fn spawn_fingerprint(provider_id: &str, config: &RuntimeSpawnConfig) -> String {
    let RuntimeSpawnConfig {
        cwd,
        permission_mode,
        validate_restored_permission_mode,
        access_mode,
        model,
        thinking_effort,
        fast_mode,
        system_prompt,
        purpose,
        resume_session_id,
        allow_bypass_permissions,
        mcp_servers,
        permission_handler,
        prompt_suggestions,
        env,
        profile,
        env_unset,
        overrides,
        profile_revision,
        profile_state_identity,
    } = config;
    let env: BTreeMap<_, _> = env.iter().flatten().collect();
    let mcp_servers: BTreeMap<_, _> = mcp_servers
        .iter()
        .flatten()
        .map(|(name, server)| (name, mcp_server(server)))
        .collect();
    format!(
        "provider={provider_id}\ncwd={cwd:?}\nmode={permission_mode:?}\n\
         validate_mode={validate_restored_permission_mode}\naccess={access_mode:?}\n\
         model={model:?}\neffort={thinking_effort:?}\nfast={fast_mode}\nsystem={system_prompt:?}\n\
         purpose={purpose:?}\nresume={resume_session_id:?}\nbypass={allow_bypass_permissions}\n\
         mcp={mcp_servers:?}\npermissions={}\nenv={env:?}\nprofile={profile:?}\n\
         env_unset={env_unset:?}\noverrides={overrides:?}\nrevision={profile_revision:?}\n\
         state={profile_state_identity:?}\nsuggestions={prompt_suggestions}",
        permission_handler.is_some(),
    )
}

fn mcp_server(server: &RuntimeMcpServerConfig) -> String {
    match server {
        RuntimeMcpServerConfig::Stdio { command, args, env } => {
            let env: Option<BTreeMap<_, _>> = env.as_ref().map(|env| env.iter().collect());
            format!("stdio {command:?} {args:?} {env:?}")
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::spawn_fingerprint;
    use cadencr_agents::adapter::{RuntimePermissionMode, RuntimeSpawnConfig};

    fn config() -> RuntimeSpawnConfig {
        RuntimeSpawnConfig {
            cwd: "/repo".into(),
            model: Some("opus".to_string()),
            env: Some(HashMap::from([
                ("A".to_string(), "1".to_string()),
                ("B".to_string(), "2".to_string()),
                ("C".to_string(), "3".to_string()),
            ])),
            ..RuntimeSpawnConfig::default()
        }
    }

    #[test]
    fn equal_configs_match_whatever_the_map_order() {
        let first = spawn_fingerprint("claude_code", &config());
        for _ in 0..8 {
            assert_eq!(spawn_fingerprint("claude_code", &config()), first);
        }
    }

    #[test]
    fn any_spawn_input_change_is_a_mismatch() {
        let base = spawn_fingerprint("claude_code", &config());
        assert_ne!(spawn_fingerprint("codex", &config()), base);
        let changes: [fn(&mut RuntimeSpawnConfig); 7] = [
            |c| c.cwd = "/repo/worktree".into(),
            |c| c.model = Some("haiku".to_string()),
            |c| c.thinking_effort = Some("high".to_string()),
            |c| c.permission_mode = Some(RuntimePermissionMode::Plan),
            |c| c.profile = Some("work".to_string()),
            |c| c.prompt_suggestions = true,
            |c| {
                c.env
                    .get_or_insert_with(HashMap::new)
                    .insert("A".to_string(), "changed".to_string());
            },
        ];
        for change in changes {
            let mut changed = config();
            change(&mut changed);
            assert_ne!(spawn_fingerprint("claude_code", &changed), base);
        }
    }
}
