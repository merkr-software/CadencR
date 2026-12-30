import type { ReactNode } from "react";
import {
  GitBranch,
  FolderTree,
  MessagesSquare,
  Package,
  SlidersHorizontal,
  SquarePen,
  Zap,
} from "lucide-react";
import type { Project } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

export type ProjectSettingsPageId =
  | "general"
  | "git"
  | "worktrees"
  | "conversations"
  | "actions"
  | "editor"
  | "publication";

export interface ProjectSettingsPage {
  id: ProjectSettingsPageId;
  label: string;
  description: string;
  icon: ReactNode;
}

const ICON_CLASS = "size-4";

/** The pages a project has: Git's need a repository, publication a plugin project. */
export function projectSettingsPages(
  { hasGit, authoringTarget }: { hasGit: boolean; authoringTarget: Project["authoring_target"] },
  t: UiTranslator,
): ProjectSettingsPage[] {
  const pages: ProjectSettingsPage[] = [
    {
      id: "general",
      label: t("project.settingsDialog.general", "General"),
      description: t(
        "project.settingsDialog.generalDescription",
        "How you recognize this project in the sidebar and wherever its name appears.",
      ),
      icon: <SlidersHorizontal className={ICON_CLASS} />,
    },
  ];
  if (hasGit) {
    pages.push(
      {
        id: "git",
        label: t("project.settingsDialog.gitAutomation", "Git & Automation"),
        description: t(
          "project.settingsDialog.worktreeDefaultsDescription",
          "Defaults applied to worktrees created for this project.",
        ),
        icon: <GitBranch className={ICON_CLASS} />,
      },
      {
        id: "worktrees",
        label: t("project.settingsDialog.worktrees", "Worktrees"),
        description: t(
          "project.settingsDialog.worktreesDescription",
          "Git worktrees created for this project's conversations.",
        ),
        icon: <FolderTree className={ICON_CLASS} />,
      },
    );
  }
  pages.push(
    {
      id: "conversations",
      label: t("project.settingsDialog.conversations", "Conversations"),
      description: t(
        "project.settingsDialog.conversationsDescription",
        "Import the conversations your agents already had in this project's folder or its worktrees, and continue them here.",
      ),
      icon: <MessagesSquare className={ICON_CLASS} />,
    },
    {
      id: "actions",
      label: t("project.settingsDialog.customActions", "Custom actions"),
      description: t(
        "project.settingsDialog.customActionsDescription",
        "This project's own actions, shown in its header before the global ones (Settings → Custom actions).",
      ),
      icon: <Zap className={ICON_CLASS} />,
    },
    {
      id: "editor",
      label: t("project.settingsDialog.editorTooling", "Editor Tooling"),
      description: t(
        "project.settingsDialog.editorToolingDescription",
        "Type checker, linter, and formatter for this project's editor. Each falls back to the global default when unset.",
      ),
      icon: <SquarePen className={ICON_CLASS} />,
    },
  );
  if (authoringTarget) {
    pages.push({
      id: "publication",
      label: t("project.settingsDialog.publication", "Publication"),
      description: t(
        "project.settingsDialog.publicationDescription",
        "Check this plugin's files, then prepare what the marketplace needs.",
      ),
      icon: <Package className={ICON_CLASS} />,
    });
  }
  return pages;
}
