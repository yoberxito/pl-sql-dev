import { WORKSPACE_LAYOUT_KEY } from '../../shared/desktop-api';

export interface WorkspaceLayout {
  theme: 'dark' | 'light';
  explorerVisible: boolean;
  resultsVisible: boolean;
  explorerWidth: number;
  resultsHeight: number;
}

export const panelLimits = {
  explorerWidth: { min: 164, max: 480 },
  resultsHeight: { min: 116, max: 480 },
} as const;

export type PanelSize = keyof typeof panelLimits;

export const defaultLayout: WorkspaceLayout = {
  theme: 'dark',
  explorerVisible: true,
  resultsVisible: true,
  explorerWidth: 250,
  resultsHeight: 212,
};

export function clampPanelSize(panel: PanelSize, value: number): number {
  const { min, max } = panelLimits[panel];
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function readLayout(legacyLayout?: string): WorkspaceLayout {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(WORKSPACE_LAYOUT_KEY) ?? legacyLayout ?? 'null');
    if (!saved || typeof saved !== 'object') return defaultLayout;
    const layout = saved as Partial<WorkspaceLayout>;
    return {
      theme: layout.theme === 'light' ? 'light' : 'dark',
      explorerVisible: typeof layout.explorerVisible === 'boolean'
        ? layout.explorerVisible : defaultLayout.explorerVisible,
      resultsVisible: typeof layout.resultsVisible === 'boolean'
        ? layout.resultsVisible : defaultLayout.resultsVisible,
      explorerWidth: readSize('explorerWidth', layout.explorerWidth),
      resultsHeight: readSize('resultsHeight', layout.resultsHeight),
    };
  } catch {
    return defaultLayout;
  }
}

function readSize(panel: PanelSize, value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? clampPanelSize(panel, value) : defaultLayout[panel];
}

export function saveLayout(layout: WorkspaceLayout): void {
  try {
    localStorage.setItem(WORKSPACE_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // The active layout still works when local storage is unavailable.
  }
}
