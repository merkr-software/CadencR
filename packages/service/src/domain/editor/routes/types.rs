use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::super::path_resolve::PathOrigin;

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ReadFileParams {
    pub project_id: i64,
    /// Feature id scopes the read to the feature's worktree when one is
    /// active. When absent, the read resolves against the project root.
    #[serde(default)]
    pub feature_id: Option<i64>,
    pub file_path: String,
    /// Opt into read-time fallback resolution (main repository fallback,
    /// deleted-worktree remapping, and leading-slash repo paths). Tab reads and
    /// background refetches keep this `false` so a deleted worktree file returns
    /// 404 instead of silently adopting the main repository copy; link
    /// navigation and reveal pass `true`.
    #[serde(default)]
    pub allow_fallback: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ReadFileResponse {
    /// Opaque content revision. Indirect user paths also bind the resolved target.
    pub revision: String,
    pub content: String,
    pub line_count: u64,
    /// True when the file is at or above `file_size::LARGE_FILE_OPEN_BYTES`.
    /// The frontend opens these read-only with language features disabled.
    pub large: bool,
    /// Canonical path on disk of the opened file.
    pub resolved_path: String,
    /// Where the opened file lives relative to the feature's editor root.
    pub origin: PathOrigin,
    /// True when OS permissions or file attributes forbid saving in place.
    pub readonly: bool,
    /// True when the requested path did not exist literally and resolved via a
    /// fallback (e.g. main repository or deleted worktree remap).
    pub remapped: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ResolveEditorPathResponse {
    /// Canonical path on disk.
    pub resolved_path: String,
    pub is_dir: bool,
    pub origin: PathOrigin,
    pub readonly: bool,
    pub remapped: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct WriteFileRequest {
    /// Last observed revision, or "missing" for exclusive creation.
    pub expected_revision: String,
    pub project_id: i64,
    #[serde(default)]
    pub feature_id: Option<i64>,
    pub file_path: String,
    pub content: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct WriteFileResponse {
    /// Revision of the bytes this request published.
    pub revision: String,
    pub success: bool,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct TreeParams {
    pub project_id: i64,
    #[serde(default)]
    pub feature_id: Option<i64>,
    #[serde(default = "default_dir_path")]
    pub dir_path: String,
}

fn default_dir_path() -> String {
    ".".to_string()
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct TreeAllParams {
    pub project_id: i64,
    #[serde(default)]
    pub feature_id: Option<i64>,
    /// When true, gitignored files are omitted from the result — fast,
    /// because the walker skips `node_modules`, `target`, etc. wholesale.
    /// When false (default) the walker traverses everything so the UI can
    /// display all files (gitignored dimmed). Callers that want the tree
    /// to paint quickly should issue the `exclude_gitignored=true` query
    /// first and then merge in the `exclude_gitignored=false` response.
    #[serde(default)]
    pub exclude_gitignored: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FileTreeEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_gitignored: bool,
    #[serde(default)]
    pub is_symlink: bool,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct TreeCountParams {
    pub project_id: i64,
    #[serde(default)]
    pub feature_id: Option<i64>,
    /// When true, gitignored sub-trees (`node_modules`, `target`, …) are not
    /// counted — matching the fast `tree-all` walk the editor renders.
    #[serde(default)]
    pub exclude_gitignored: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TreeCountResponse {
    pub count: u64,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ContentSearchParams {
    pub project_id: i64,
    #[serde(default)]
    pub feature_id: Option<i64>,
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default = "default_true")]
    pub respect_gitignore: bool,
    pub include_pattern: Option<String>,
    pub exclude_pattern: Option<String>,
    #[serde(default = "default_content_limit")]
    pub limit: usize,
}

fn default_true() -> bool {
    true
}

fn default_content_limit() -> usize {
    500
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ContentMatch {
    pub path: String,
    pub line_number: u64,
    pub line_content: String,
    pub match_start: usize,
    pub match_end: usize,
    pub context_before: Vec<String>,
    pub context_after: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ContentSearchResponse {
    pub matches: Vec<ContentMatch>,
    pub truncated: bool,
    /// Files left unsearched because they are larger than
    /// `max_file_bytes`: a match inside them is not in `matches`.
    pub skipped_large_files: u64,
    /// The size above which a file is skipped.
    pub max_file_bytes: u64,
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct SearchParams {
    pub project_id: i64,
    #[serde(default)]
    pub feature_id: Option<i64>,
    pub query: Option<String>,
    /// Include directories in the results (used by the `@` file-mention
    /// picker). Defaults to false so the file-open palette stays files-only.
    #[serde(default)]
    pub include_dirs: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FileMatchResult {
    pub path: String,
    pub positions: Vec<u32>,
    pub is_dir: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FileSearchResponse {
    pub files: Vec<FileMatchResult>,
    /// Entries the search could not read (a folder or file it may not open)
    /// and left out, with everything under them: `files` may be missing
    /// matches when this is not zero. An entry removed mid-search is not
    /// counted: nothing that exists is missing.
    pub skipped_entries: u32,
    /// Lines of applied ignore files (`.gitignore`, `.ignore`, `info/exclude`,
    /// in the project or a parent folder) the search could not parse and so
    /// did not apply: `files` may hold files they would have hidden. A
    /// `.gitignore` outside the project's repository is not applied and not
    /// counted; an ignore file that can't be read at all is skipped unseen.
    pub invalid_ignore_rules: u32,
}
