import { z } from "zod";
import { parseJsonSetting } from "@/lib/json-setting";
import type { UiTranslator } from "@/lib/i18n/ui";

export const SIDEBAR_WORKSPACES_KEY = "sidebar_workspaces";
export const DEFAULT_SIDEBAR_WORKSPACE_ID = "default";
export const SIDEBAR_WORKSPACE_NAME_MAX_LENGTH = 80;
export const SIDEBAR_WORKSPACE_ICON_MAX_LENGTH = 64;

export const sidebarWorkspaceIdSchema = z.string().min(1);

const defaultIcons = ["🏠", "🧭", "🎨", "📚", "🌱", "⚙️", "🛰️", "⚡"] as const;
const iconSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function isSidebarWorkspaceIcon(icon: string): boolean {
  return (
    icon.length <= SIDEBAR_WORKSPACE_ICON_MAX_LENGTH &&
    /[\p{L}\p{N}\p{P}\p{S}]/u.test(icon) &&
    iconSegmenter.segment(icon).containing(0)?.segment === icon
  );
}

const workspacePreferencesSchema = z.object({
  name: z.string().trim().min(1).max(SIDEBAR_WORKSPACE_NAME_MAX_LENGTH),
  icon: z.string().trim().refine(isSidebarWorkspaceIcon).optional().catch(undefined),
  defaultModel: z.object({ providerId: z.string().min(1), modelId: z.string().min(1) }).optional(),
  defaultProfile: z
    .object({ providerId: z.string().min(1), profileId: z.string().min(1) })
    .optional(),
  lightThemeId: z.string().min(1).optional(),
  darkThemeId: z.string().min(1).optional(),
});

const workspaceSchema = workspacePreferencesSchema.extend({ id: sidebarWorkspaceIdSchema });
const configurationSchema = z
  .object({
    workspaces: z.array(workspaceSchema),
    projectWorkspaceIds: z.record(z.string().regex(/^[1-9]\d*$/), sidebarWorkspaceIdSchema),
  })
  .refine(({ workspaces }) => {
    const ids = new Set(workspaces.map(({ id }) => id));
    return ids.has(DEFAULT_SIDEBAR_WORKSPACE_ID) && ids.size === workspaces.length;
  });

export type SidebarWorkspace = z.infer<typeof workspaceSchema>;
export type SidebarWorkspacePreferences = z.infer<typeof workspacePreferencesSchema>;
export type SidebarWorkspaceDirection = -1 | 1;

export interface SidebarWorkspaceSelectionOptions {
  animate?: boolean;
  direction?: SidebarWorkspaceDirection;
}

export interface SidebarWorkspaceConfiguration {
  workspaces: readonly SidebarWorkspace[];
  projectWorkspaceIds: Readonly<Record<number, string>>;
}

export const DEFAULT_SIDEBAR_WORKSPACE: SidebarWorkspace = {
  id: DEFAULT_SIDEBAR_WORKSPACE_ID,
  name: "Default",
};

export const DEFAULT_SIDEBAR_WORKSPACE_CONFIGURATION: SidebarWorkspaceConfiguration = {
  workspaces: [DEFAULT_SIDEBAR_WORKSPACE],
  projectWorkspaceIds: {},
};

export function parseSidebarWorkspaceConfiguration(raw: string | null | undefined) {
  return parseJsonSetting(raw, configurationSchema, "Invalid workspace configuration.");
}

export function findSidebarWorkspace(configuration: SidebarWorkspaceConfiguration, id: string) {
  return (
    configuration.workspaces.find((workspace) => workspace.id === id) ??
    configuration.workspaces.find((workspace) => workspace.id === DEFAULT_SIDEBAR_WORKSPACE_ID) ??
    DEFAULT_SIDEBAR_WORKSPACE
  );
}

export function sidebarWorkspaceNeighbors(
  workspaces: readonly SidebarWorkspace[],
  activeId: string,
): Readonly<Record<SidebarWorkspaceDirection, SidebarWorkspace>> | undefined {
  const index = workspaces.findIndex((workspace) => workspace.id === activeId);
  const count = workspaces.length;
  if (count < 2 || index < 0) return undefined;
  return {
    [-1]: workspaces[(index - 1 + count) % count],
    [1]: workspaces[(index + 1) % count],
  };
}

export function sidebarWorkspaceLabel(workspace: SidebarWorkspace, t: UiTranslator): string {
  return workspace.id === DEFAULT_SIDEBAR_WORKSPACE_ID &&
    workspace.name === DEFAULT_SIDEBAR_WORKSPACE.name
    ? t("sidebar.workspaces.default", "Default")
    : workspace.name;
}

export function sidebarWorkspaceIcon(workspace: Pick<SidebarWorkspace, "icon">, index: number) {
  return workspace.icon ?? defaultIcons[index % defaultIcons.length] ?? defaultIcons[0];
}
