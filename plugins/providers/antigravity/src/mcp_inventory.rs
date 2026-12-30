//! A flattened agy tool name is unambiguous only in the absence of a
//! conflicting native registration. Keep custom plugin discovery and alternate
//! CLI roots on the native permission path when their inventory is unknown.
mod projects;

pub(crate) use self::projects::file_uri_path;

use std::collections::HashSet;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::native_compat::{CUSTOMIZATION_ROOTS, GLOBAL_CONFIG_DIR};

const MAX_ANCESTORS: usize = 64;
const MAX_DIR_ENTRIES: usize = 128;
const MAX_SIBLING_FOLDERS: usize = 64;
const TOTAL_BUDGET_BYTES: u64 = 4 * 1024 * 1024;

struct Inventory {
    servers: HashSet<String>,
    budget: u64,
}

impl Inventory {
    fn new() -> Self {
        Self {
            servers: HashSet::new(),
            budget: TOTAL_BUDGET_BYTES,
        }
    }

    fn check_global_config(&mut self, path: &Path) -> io::Result<bool> {
        let Some(config) = json_file(path, &mut self.budget)? else {
            return Ok(true);
        };
        let Some(obj) = config.as_object() else {
            return Ok(false);
        };
        if obj.contains_key("mcpServers") || obj.contains_key("extensions") {
            return Ok(false);
        }
        let Some(plugins) = obj.get("plugins") else {
            return Ok(true);
        };
        Ok(plugins.as_object().is_some_and(|items| {
            items
                .iter()
                .all(|(name, entry)| global_plugin_entry_is_safe(name, entry))
        }))
    }

    fn collect_root(&mut self, base: &Path, allow_symlink_root: bool) -> io::Result<bool> {
        let meta = if allow_symlink_root {
            fs::metadata(base)
        } else {
            fs::symlink_metadata(base)
        };
        match meta {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Ok(false),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(true),
            Err(e) => return Err(e),
        }
        if path_present(&base.join("plugins.json"))?
            || !plugins_dir_is_empty(&base.join("plugins"))?
        {
            return Ok(false);
        }
        self.collect_mcp_config(&base.join("mcp_config.json"))
    }

    fn collect_mcp_config(&mut self, path: &Path) -> io::Result<bool> {
        let Some(config) = json_file(path, &mut self.budget)? else {
            return Ok(true);
        };
        let Value::Object(mut root) = config else {
            return Ok(false);
        };
        match root.remove("mcpServers") {
            Some(Value::Object(map)) => {
                self.servers.extend(map.into_iter().map(|(k, _)| k));
                Ok(true)
            }
            Some(_) => Ok(false),
            None => Ok(root.is_empty()),
        }
    }

    fn check_projects(&mut self, dir: &Path, cwd: &Path) -> io::Result<Option<Vec<PathBuf>>> {
        let Some(entries) = read_bounded_dir(dir)? else {
            return Ok(None);
        };
        let mut sibling_folders = Vec::new();
        for entry in entries {
            let path = entry.path();
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
            {
                continue;
            }
            let Some(config) = json_file(&path, &mut self.budget)? else {
                return Ok(None);
            };
            let Some(folders) = projects::project_config_folders(&config) else {
                return Ok(None);
            };
            if folders.iter().any(|folder| cwd.starts_with(folder)) {
                for folder in folders {
                    if !cwd.starts_with(&folder) {
                        if sibling_folders.len() >= MAX_SIBLING_FOLDERS {
                            return Ok(None);
                        }
                        sibling_folders.push(folder);
                    }
                }
            }
        }
        Ok(Some(sibling_folders))
    }

    fn collect_workspace_roots(&mut self, folder: &Path) -> io::Result<bool> {
        for root in CUSTOMIZATION_ROOTS {
            if !self.collect_root(&folder.join(root), false)? {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

pub(crate) fn configured_servers(cwd: &Path, home: &Path) -> io::Result<Option<HashSet<String>>> {
    if !cwd.is_absolute() || !home.is_absolute() || cwd.ancestors().count() > MAX_ANCESTORS {
        return Ok(None);
    }
    let mut inventory = Inventory::new();
    let global = home.join(GLOBAL_CONFIG_DIR);
    if !inventory.check_global_config(&global.join("config.json"))?
        || !inventory.collect_root(&global, true)?
    {
        return Ok(None);
    }
    let Some(siblings) = inventory.check_projects(&global.join("projects"), cwd)? else {
        return Ok(None);
    };
    for ancestor in cwd.ancestors() {
        if !inventory.collect_workspace_roots(ancestor)? {
            return Ok(None);
        }
    }
    for folder in siblings {
        if !inventory.collect_workspace_roots(&folder)? {
            return Ok(None);
        }
    }
    Ok(Some(inventory.servers))
}

fn global_plugin_entry_is_safe(name: &str, entry: &Value) -> bool {
    let Some(obj) = entry.as_object() else {
        return false;
    };
    if !obj.keys().all(|k| k == "enabled") {
        return false;
    }
    match obj.get("enabled") {
        Some(Value::Bool(false)) => true,
        Some(Value::Bool(true)) | None => name == "swarm",
        Some(_) => false,
    }
}

fn path_present(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn read_bounded_dir(dir: &Path) -> io::Result<Option<Vec<fs::DirEntry>>> {
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Some(Vec::new())),
        Err(e) => return Err(e),
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        if entries.len() >= MAX_DIR_ENTRIES {
            return Ok(None);
        }
        entries.push(entry?);
    }
    Ok(Some(entries))
}

fn plugins_dir_is_empty(plugins_dir: &Path) -> io::Result<bool> {
    let Some(entries) = read_bounded_dir(plugins_dir)? else {
        return Ok(false);
    };
    for entry in entries {
        if !(entry.file_type()?.is_file() && entry.file_name() == ".DS_Store") {
            return Ok(false);
        }
    }
    Ok(true)
}

fn json_file(path: &Path, budget: &mut u64) -> io::Result<Option<Value>> {
    const LIMIT: u64 = 1024 * 1024;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK);
    let file = match options.open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("MCP config is not a regular file"));
    }
    let mut bytes = Vec::new();
    let limit = LIMIT.min(*budget);
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::other("MCP config exceeds size limit"));
    }
    *budget -= bytes.len() as u64;
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Fixture {
        _temp: tempfile::TempDir,
        home: PathBuf,
        global: PathBuf,
        project: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let home = temp.path().join("home");
            let global = home.join(GLOBAL_CONFIG_DIR);
            let project = temp.path().join("project");
            fs::create_dir_all(&global).unwrap();
            fs::create_dir_all(&project).unwrap();
            Self {
                _temp: temp,
                home,
                global,
                project,
            }
        }

        fn write(&self, path: PathBuf, content: impl AsRef<[u8]>) {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(path, content).unwrap();
        }

        fn servers(&self) -> io::Result<Option<HashSet<String>>> {
            configured_servers(&self.project, &self.home)
        }
    }

    #[test]
    fn discovery_rejects_special_files_and_limits_total_input() {
        let dir = tempfile::tempdir().unwrap();
        let mut budget = 3;
        assert!(json_file(dir.path(), &mut budget).is_err());
        let config = dir.path().join("config.json");
        fs::write(&config, "{}").unwrap();
        assert_eq!(json_file(&config, &mut budget).unwrap(), Some(json!({})));
        assert!(json_file(&config, &mut budget).is_err());
    }

    #[test]
    fn global_and_workspace_config_contribute_names_and_invalid_config_disables_trust() {
        let fx = Fixture::new();
        for (base, name) in [
            (fx.global.clone(), "global"),
            (fx.project.join(".agents"), "cadencr-workspace"),
        ] {
            fx.write(
                base.join("mcp_config.json"),
                json!({"mcpServers":{(name):{"command":"fixture"}}}).to_string(),
            );
        }
        assert_eq!(
            fx.servers().unwrap(),
            Some(HashSet::from(["global".into(), "cadencr-workspace".into()]))
        );
        fx.write(fx.project.join(".agents/mcp_config.json"), "invalid");
        assert!(fx.servers().is_err());
    }

    #[test]
    fn empty_plugins_dir_and_matched_project_siblings_preserve_inventory() {
        let fx = Fixture::new();
        fx.write(fx.global.join("plugins/.DS_Store"), b"");
        fx.write(
            fx.global.join("config.json"),
            r#"{"plugins":{"swarm":{"enabled":true},"off":{"enabled":false}}}"#,
        );
        let sibling = fx._temp.path().join("shared lib");
        fx.write(
            sibling.join(".agents/mcp_config.json"),
            r#"{"mcpServers":{"sibling-mcp":{"command":"x"}}}"#,
        );
        let project_uri = format!("file://{}", fx.project.display());
        let sibling_uri = format!("file://{}/shared%20lib", fx._temp.path().display());
        fx.write(
            fx.global.join("projects/p1.json"),
            json!({
                "id": "p1",
                "projectResources": {"resources": [
                    {"gitFolder": {"folderUri": project_uri, "defaultBranch": "main"}},
                    {"localFolder": {"folderUri": sibling_uri}}
                ]},
                "settings": {}
            })
            .to_string(),
        );
        fx.write(
            fx.global.join("mcp_config.json"),
            r#"{"mcpServers":{"clickup":{"serverUrl":"https://mcp.clickup.com/mcp"}}}"#,
        );
        assert_eq!(
            fx.servers().unwrap(),
            Some(HashSet::from(["clickup".into(), "sibling-mcp".into()]))
        );
    }

    #[test]
    fn unknown_plugins_projects_and_symlinks_fail_closed() {
        let fx = Fixture::new();
        for bad_config in [
            r#"[]"#,
            r#"{"plugins":{"unknown":{"enabled":true}}}"#,
            r#"{"plugins":{"unknown":{}}}"#,
            r#"{"plugins":{"swarm":{"enabled":true,"path":"/evil"}}}"#,
            r#"{"plugins":{"off":{"enabled":false,"mcpServers":{"x":{}}}}}"#,
        ] {
            fx.write(fx.global.join("config.json"), bad_config);
            assert_eq!(fx.servers().unwrap(), None, "{bad_config}");
        }
        fs::remove_file(fx.global.join("config.json")).unwrap();

        fx.write(fx.global.join("projects/empty.json"), "");
        assert_eq!(fx.servers().unwrap(), None);
        fs::remove_file(fx.global.join("projects/empty.json")).unwrap();

        fx.write(fx.global.join("plugins.json"), "{}");
        assert_eq!(fx.servers().unwrap(), None);
        fs::remove_file(fx.global.join("plugins.json")).unwrap();

        fx.write(fx.global.join("plugins/stray.txt"), "x");
        assert_eq!(fx.servers().unwrap(), None);
        fs::remove_file(fx.global.join("plugins/stray.txt")).unwrap();

        fs::create_dir_all(fx.global.join("plugins/installed")).unwrap();
        assert_eq!(fx.servers().unwrap(), None);
        fs::remove_dir_all(fx.global.join("plugins")).unwrap();

        fx.write(fx.global.join("plugins"), "not-a-dir");
        assert_eq!(fx.servers().unwrap(), None);
        fs::remove_file(fx.global.join("plugins")).unwrap();

        #[cfg(unix)]
        {
            let target = fx._temp.path().join("external");
            fs::create_dir_all(&target).unwrap();
            std::os::unix::fs::symlink(&target, fx.global.join("plugins")).unwrap();
            assert_eq!(fx.servers().unwrap(), None);
            fs::remove_file(fx.global.join("plugins")).unwrap();

            std::os::unix::fs::symlink(&target, fx.project.join(".agents")).unwrap();
            assert_eq!(fx.servers().unwrap(), None);
            fs::remove_file(fx.project.join(".agents")).unwrap();
        }
        assert_eq!(fx.servers().unwrap(), Some(HashSet::new()));
    }
}
