/// The two archive tools: one stays in the caller's project, the other reaches
/// any project. Everything else about them is the same.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ArchiveTool {
    Project,
    Workspace,
}

impl ArchiveTool {
    pub(crate) fn server_name(self) -> &'static str {
        match self {
            Self::Project => "cadencr-project",
            Self::Workspace => "cadencr-workspace",
        }
    }

    pub(crate) fn tool_name(self) -> &'static str {
        match self {
            Self::Project => "project_archive_session",
            Self::Workspace => "workspace_archive_session",
        }
    }

    pub(crate) fn endpoint(self) -> &'static str {
        match self {
            Self::Project => "/internal/mcp/project/archive-session",
            Self::Workspace => "/internal/mcp/workspace/archive-session",
        }
    }

    pub(crate) fn allows_cross_project(self) -> bool {
        matches!(self, Self::Workspace)
    }
}
