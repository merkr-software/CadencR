use crate::error::SdkError;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const SYNCED_NAMESPACE: &str = "anthropic-skills";

/// Which of the names the CLI lists (`listed`) are skills synced from
/// claude.ai, kept in `<config_dir>/skills/synced/<bucket>/<skill>/SKILL.md`.
///
/// The CLI lists such a skill under its bare name, or as
/// `anthropic-skills:<skill>` when another entry owns the bare name: with both
/// listed, the bare one is not the synced skill.
///
/// The folder is an undocumented detail of the CLI, so it only classifies what
/// the CLI lists and never adds a name. Only directory names are read.
pub fn synced_skill_names(
    config_dir: &Path,
    listed: &HashSet<&str>,
) -> Result<HashSet<String>, SdkError> {
    let mut names = HashSet::new();
    for bucket in visible_subdirs(&config_dir.join("skills/synced"))? {
        for skill_dir in visible_subdirs(&bucket)? {
            let Some(skill) = skill_dir.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !skill_dir.join("SKILL.md").is_file() {
                continue;
            }
            let namespaced = format!("{SYNCED_NAMESPACE}:{skill}");
            if listed.contains(namespaced.as_str()) {
                names.insert(namespaced);
            } else if listed.contains(skill) {
                names.insert(skill.to_string());
            }
        }
    }
    Ok(names)
}

fn visible_subdirs(dir: &Path) -> Result<Vec<PathBuf>, SdkError> {
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut subdirs = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(SdkError::IoError)? {
        let entry = entry.map_err(SdkError::IoError)?;
        let hidden = entry.file_name().as_encoded_bytes().starts_with(b".");
        if !hidden && entry.path().is_dir() {
            subdirs.push(entry.path());
        }
    }
    Ok(subdirs)
}

#[cfg(test)]
mod tests {
    use super::synced_skill_names;
    use std::collections::HashSet;
    use std::path::Path;
    use tempfile::TempDir;

    fn add_skill(config_dir: &Path, relative: &str) {
        let dir = config_dir.join("skills/synced").join(relative);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), "Body").unwrap();
    }

    fn classify(config_dir: &Path, listed: &[&str]) -> Vec<String> {
        let listed: HashSet<&str> = listed.iter().copied().collect();
        let mut names: Vec<String> = synced_skill_names(config_dir, &listed)
            .unwrap()
            .into_iter()
            .collect();
        names.sort();
        names
    }

    #[test]
    fn matches_the_bare_and_the_namespaced_form() {
        let config = TempDir::new().unwrap();
        add_skill(config.path(), "bucket/docx");
        add_skill(config.path(), "other-bucket/computer-use");

        assert_eq!(
            classify(config.path(), &["docx", "anthropic-skills:computer-use"]),
            ["anthropic-skills:computer-use", "docx"]
        );
    }

    #[test]
    fn the_bare_name_belongs_to_another_entry_when_the_namespaced_one_is_listed() {
        let config = TempDir::new().unwrap();
        add_skill(config.path(), "bucket/deep-research");

        assert_eq!(
            classify(
                config.path(),
                &["deep-research", "anthropic-skills:deep-research"]
            ),
            ["anthropic-skills:deep-research"]
        );
    }

    #[test]
    fn ignores_other_namespaces_and_near_names_and_names_the_cli_does_not_list() {
        let config = TempDir::new().unwrap();
        add_skill(config.path(), "bucket/docx");
        add_skill(config.path(), "bucket/unlisted");

        let listed = ["someplugin:docx", "docx2", "Docx", "compact"];
        assert!(classify(config.path(), &listed).is_empty());
    }

    #[test]
    fn ignores_hidden_folders_files_and_folders_without_a_skill_file() {
        let config = TempDir::new().unwrap();
        add_skill(config.path(), "bucket/.staging/staged");
        add_skill(config.path(), "bucket/.hidden");
        add_skill(config.path(), ".bucket/pdf");
        let bucket = config.path().join("skills/synced/bucket");
        std::fs::create_dir_all(bucket.join("empty")).unwrap();
        std::fs::write(bucket.join("manifest.json"), "{}").unwrap();

        let listed = [
            ".staging",
            "staged",
            ".hidden",
            "pdf",
            "empty",
            "manifest.json",
        ];
        assert!(classify(config.path(), &listed).is_empty());
    }

    #[test]
    fn a_missing_or_empty_folder_classifies_nothing() {
        let config = TempDir::new().unwrap();
        assert!(classify(config.path(), &["docx"]).is_empty());
        std::fs::create_dir_all(config.path().join("skills/synced")).unwrap();
        assert!(classify(config.path(), &["docx"]).is_empty());
    }

    #[test]
    fn an_unreadable_folder_is_an_error() {
        use std::os::unix::fs::PermissionsExt;

        let config = TempDir::new().unwrap();
        add_skill(config.path(), "bucket/docx");
        let synced = config.path().join("skills/synced");
        let set_mode = |mode| {
            std::fs::set_permissions(&synced, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        set_mode(0o000);
        let root_ignores_modes = std::fs::read_dir(&synced).is_ok();
        let result = synced_skill_names(config.path(), &HashSet::from(["docx"]));
        set_mode(0o755);

        assert!(root_ignores_modes || result.is_err());
    }
}
