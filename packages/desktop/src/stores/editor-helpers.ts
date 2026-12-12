import {
  isUntitledPath,
  type EditorFeatureState,
  type EditorPaneState,
  type EditorSplitNode,
  type EditorTab,
} from "./editor-store-types";

// ---------------------------------------------------------------------------
// Pane state helpers
// ---------------------------------------------------------------------------

export const DEFAULT_PANE_ID = "main";

export const defaultPaneState: EditorPaneState = {
  tabs: [],
  activeFilePath: null,
};

const defaultSplitTree: EditorSplitNode = { type: "leaf", id: DEFAULT_PANE_ID };

export const defaultFeatureState: EditorFeatureState = {
  splitTree: defaultSplitTree,
  panes: { [DEFAULT_PANE_ID]: { ...defaultPaneState } },
  activePaneId: DEFAULT_PANE_ID,
  sidebarVisible: true,
};

export function needsProtection(tab: EditorTab): boolean {
  return tab.isDirty || Boolean(tab.pendingWrites) || isUntitledPath(tab.filePath);
}

export function appendTab(pane: EditorPaneState, tab: EditorTab, limit: number): EditorPaneState {
  // A soft limit: never evict a draft or the tab we are about to activate.
  const tabs = [...pane.tabs];
  if (limit > 0 && tabs.length >= limit) {
    const index = tabs.findIndex((candidate) => !needsProtection(candidate));
    if (index >= 0) tabs.splice(index, 1);
  }
  tabs.push(tab);
  return { tabs: disambiguateTabNames(tabs), activeFilePath: tab.filePath };
}

export function hasUnsavedEditorWork(feature: EditorFeatureState | undefined): boolean {
  if (feature === undefined) return false;
  return Object.values(feature.panes).some((pane) => pane.tabs.some(needsProtection));
}

export function getFileName(filePath: string): string {
  return filePath.split("/").at(-1) ?? filePath;
}

/** Compute disambiguated names for all tabs in a pane. */
export function disambiguateTabNames(tabs: EditorTab[]): EditorTab[] {
  const nameCounts = new Map<string, number>();
  for (const t of tabs) {
    nameCounts.set(t.fileName, (nameCounts.get(t.fileName) ?? 0) + 1);
  }
  return tabs.map((t) => {
    if ((nameCounts.get(t.fileName) ?? 0) > 1) {
      const parts = t.filePath.split("/");
      const disambig = parts.length >= 2 ? `${parts.at(-2)}/${t.fileName}` : t.fileName;
      return { ...t, disambiguatedName: disambig };
    }
    return { ...t, disambiguatedName: t.fileName };
  });
}

export function updatePane(
  feature: EditorFeatureState,
  paneId: string,
  updater: (pane: EditorPaneState) => EditorPaneState,
): EditorFeatureState {
  const pane = feature.panes[paneId] ?? { ...defaultPaneState };
  return { ...feature, panes: { ...feature.panes, [paneId]: updater(pane) } };
}

export function updateFeature(
  state: { features: Record<number, EditorFeatureState> },
  featureId: number,
  next: EditorFeatureState,
): { features: Record<number, EditorFeatureState> } {
  return { features: { ...state.features, [featureId]: next } };
}

export function nextPaneId(): string {
  return `editor-pane-${crypto.randomUUID()}`;
}
