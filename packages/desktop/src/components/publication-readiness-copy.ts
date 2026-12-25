import type { PublicationReadinessResponse } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

/** What a project publishes; `plugin` is one of several parts. */
export type PublicationKind = "provider" | "theme" | "tab" | "plugin";

export function readinessTitle(kind: PublicationKind, t: UiTranslator): string {
  switch (kind) {
    case "tab":
      return t("marketplace.publication.readiness.tabTitle", "Custom tab publication preparation");
    case "theme":
      return t("marketplace.publication.readiness.themeTitle", "Theme publication preparation");
    case "provider":
      return t(
        "marketplace.publication.readiness.providerTitle",
        "Provider publication preparation",
      );
    case "plugin":
      return t("marketplace.publication.readiness.pluginTitle", "Plugin publication preparation");
  }
}

export function readinessDescription(kind: PublicationKind, t: UiTranslator): string {
  switch (kind) {
    case "plugin":
      return t(
        "marketplace.publication.readiness.pluginDescription",
        "Review the local prerequisites of every part. This does not publish to GitHub, create a release, or submit to a registry.",
      );
    case "tab":
      return t(
        "marketplace.publication.readiness.tabDescription",
        "Review local tab prerequisites. This does not publish to GitHub, create a release, or submit to a registry.",
      );
    case "theme":
      return t(
        "marketplace.publication.readiness.themeDescription",
        "Review local theme prerequisites. This does not publish to GitHub, create a release, or submit to a registry.",
      );
    case "provider":
      return t(
        "marketplace.publication.readiness.providerDescription",
        "Review local provider prerequisites. This does not publish to GitHub, create a release, or submit to a registry.",
      );
  }
}

export function readinessSummary(
  kind: PublicationKind,
  prepared: boolean,
  t: UiTranslator,
): string {
  switch (kind) {
    case "plugin":
      return t(
        "marketplace.publication.readiness.pluginSummary",
        "A plugin with several parts is packed with the cadencr command line, then needs a source release and registry verification. Local checks do not publish anything.",
      );
    case "tab":
      return t(
        "marketplace.publication.readiness.tabSummary",
        "Custom tab publication requires a validated manifest, compiled web output, source release, and registry verification. Local checks do not publish anything.",
      );
    case "theme":
      return prepared
        ? t(
            "marketplace.publication.readiness.themePrepared",
            "No blocking local issues found. This is not publication approval: closed declarative packaging, source-release, maintainer, and registry verification remain.",
          )
        : t(
            "marketplace.publication.readiness.themeBlocked",
            "Local theme preparation has blocking issues. Strict declarative document and raster validation, source-release, maintainer, and registry verification are required.",
          );
    case "provider":
      return prepared
        ? t(
            "marketplace.publication.readiness.providerPrepared",
            "No blocking local issues found. This is not release or publication approval: packaging, connector conformance, source-release, maintainer, and registry verification remain.",
          )
        : t(
            "marketplace.publication.readiness.providerBlocked",
            "Local package preparation has blocking issues. Passing these checks still requires packaging, connector conformance, source-release, maintainer, and registry verification.",
          );
  }
}

/**
 * A check's name in the user's language. The checks of a plugin's parts are
 * called `<part folder>/<check id>`: the same names, after the folder.
 */
export function readinessCheckLabel(
  check: PublicationReadinessResponse["checks"][number],
  t: UiTranslator,
): string {
  const cut = check.id.lastIndexOf("/");
  const label = checkLabel(check.id.slice(cut + 1), t);
  // A check this version does not know keeps the service's own label.
  if (label === null) return check.label;
  return cut === -1 ? label : `${check.id.slice(0, cut)} · ${label}`;
}

function checkLabel(id: string, t: UiTranslator): string | null {
  switch (id) {
    case "tab-build":
      return t("marketplace.publication.readiness.checks.tab", "Compiled custom tab");
    case "theme-document":
      return t("marketplace.publication.readiness.checks.theme", "Declarative theme");
    case "workspace_identity":
      return t("marketplace.publication.readiness.checks.workspaceIdentity", "Workspace identity");
    case "host_descriptor":
      return t("marketplace.publication.readiness.checks.hostDescriptor", "Host descriptor");
    case "repository":
      return t("marketplace.publication.readiness.checks.repository", "Source repository");
    case "license_metadata":
      return t("marketplace.publication.readiness.checks.licenseMetadata", "License metadata");
    case "distribution":
      return t("marketplace.publication.readiness.checks.distribution", "Binary distribution");
    case "license_file":
      return t("marketplace.publication.readiness.checks.licenseFile", "License file");
    case "icon":
      return t("marketplace.publication.readiness.checks.icon", "Provider icon");
    case "executable":
      return t("marketplace.publication.readiness.checks.executable", "Provider executable");
    case "git_root":
      return t("marketplace.publication.readiness.checks.gitRoot", "Git repository");
    case "git_head":
      return t("marketplace.publication.readiness.checks.gitHead", "Git revision");
    case "git_clean":
      return t("marketplace.publication.readiness.checks.gitWorktree", "Git worktree");
    case "plugin-manifest":
      return t("marketplace.publication.readiness.checks.pluginManifest", "Plugin manifest");
    case "plugin-parts":
      return t("marketplace.publication.readiness.checks.pluginParts", "Versions and ids");
    case "tab-kind":
      return t("marketplace.publication.readiness.checks.tabKind", "Tab or page");
    case "lsp":
      return t("marketplace.publication.readiness.checks.languageServer", "Language server");
    default:
      return null;
  }
}
