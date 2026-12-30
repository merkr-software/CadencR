//! The repository's own description template, read from the target branch as
//! the forges do.

use std::path::Path;

use crate::error::AppError;
use crate::host::GitHost;
use crate::shared::git_cli::{
    bytes_to_string_lossy, run_git_background, run_git_background_bounded, BoundedGitOutput,
};
use crate::shared::git_z;

/// A longer file is not a form someone fills in.
const MAX_TEMPLATE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Template {
    pub path: String,
    pub text: String,
}

pub async fn find(root: &Path, base: &str, host: GitHost) -> Result<Option<Template>, AppError> {
    let paths = candidates(root, base, host).await?;
    let Some(path) = choose(&paths, host) else {
        return Ok(None);
    };
    let object = format!("{base}:{path}");
    let output = run_git_background_bounded(&["show", &object], root, MAX_TEMPLATE_BYTES).await?;
    let BoundedGitOutput::Bytes(bytes) = output else {
        return Ok(None);
    };
    let text = bytes_to_string_lossy(bytes).trim().to_string();
    Ok((!text.is_empty()).then_some(Template { path, text }))
}

/// Files of the only folders a template is looked for in.
async fn candidates(root: &Path, base: &str, host: GitHost) -> Result<Vec<String>, AppError> {
    let listing = ["ls-tree", "--full-tree", "--name-only", "-z", base];
    let folders: &[&str] = if host == GitHost::GitLab {
        &[".gitlab/merge_request_templates/"]
    } else {
        &[
            ".github/",
            "docs/",
            ".github/PULL_REQUEST_TEMPLATE/",
            ".github/pull_request_template/",
            "PULL_REQUEST_TEMPLATE/",
            "docs/PULL_REQUEST_TEMPLATE/",
        ]
    };
    let mut inside = listing.to_vec();
    inside.extend_from_slice(folders);
    let mut names = run_git_background(&inside, root).await?;
    if host != GitHost::GitLab {
        names.push('\0');
        names.push_str(&run_git_background(&listing, root).await?);
    }
    Ok(git_z::paths(&names))
}

/// The template the forge itself would open the form with. Several named
/// templates are a choice only the user can make, so none is picked.
fn choose(paths: &[String], host: GitHost) -> Option<String> {
    let find = |wanted: &str| {
        let path = paths.iter().find(|path| path.eq_ignore_ascii_case(wanted));
        path.cloned()
    };
    if host == GitHost::GitLab {
        return find(".gitlab/merge_request_templates/default.md")
            .or_else(|| only_file(paths, ".gitlab/merge_request_templates/"));
    }
    [".github/", "", "docs/"]
        .iter()
        .find_map(|folder| {
            find(&format!("{folder}pull_request_template.md"))
                .or_else(|| find(&format!("{folder}pull_request_template.txt")))
        })
        .or_else(|| {
            [".github/", "", "docs/"]
                .iter()
                .find_map(|folder| only_file(paths, &format!("{folder}pull_request_template/")))
        })
}

fn only_file(paths: &[String], folder: &str) -> Option<String> {
    let mut found = paths.iter().filter(|path| {
        let path = path.to_ascii_lowercase();
        path.strip_prefix(folder)
            .is_some_and(|name| name.ends_with(".md") && !name.contains('/'))
    });
    let first = found.next()?;
    found.next().is_none().then(|| first.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chosen(paths: &[&str], host: GitHost) -> Option<String> {
        let paths: Vec<String> = paths.iter().map(ToString::to_string).collect();
        choose(&paths, host)
    }

    #[test]
    fn github_reads_its_three_places_whatever_the_case() {
        let github = GitHost::GitHub;
        assert_eq!(
            chosen(
                &[
                    "docs/pull_request_template.md",
                    ".github/PULL_REQUEST_TEMPLATE.md"
                ],
                github
            )
            .as_deref(),
            Some(".github/PULL_REQUEST_TEMPLATE.md")
        );
        assert_eq!(
            chosen(&["README.md", "Pull_Request_Template.md"], github).as_deref(),
            Some("Pull_Request_Template.md")
        );
        assert_eq!(chosen(&["README.md", ".github/workflows"], github), None);
    }

    #[test]
    fn a_folder_of_templates_counts_only_when_it_leaves_no_choice() {
        let one = [".github/PULL_REQUEST_TEMPLATE/feature.md"];
        assert_eq!(chosen(&one, GitHost::GitHub).as_deref(), Some(one[0]));
        let two = [one[0], ".github/PULL_REQUEST_TEMPLATE/bug.md"];
        assert_eq!(chosen(&two, GitHost::GitHub), None);
    }

    #[test]
    fn gitlab_prefers_its_default_template() {
        let paths = [
            ".gitlab/merge_request_templates/Bug.md",
            ".gitlab/merge_request_templates/Default.md",
        ];
        assert_eq!(chosen(&paths, GitHost::GitLab).as_deref(), Some(paths[1]));
        assert_eq!(
            chosen(&paths[..1], GitHost::GitLab).as_deref(),
            Some(paths[0])
        );
        assert_eq!(chosen(&["pull_request_template.md"], GitHost::GitLab), None);
    }
}
