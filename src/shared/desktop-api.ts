import type { ToolsApi } from './tools';
import type { PlsqlApi } from './plsql';
import type { TransferApi } from './transfer';
import type { GridApi } from './grid';
import type { ExecutionApi } from './execution';
import type { EditorApi } from './editor';
import type { CatalogApi } from './catalog';
import type { ConnectionsApi } from './connections';

export const WORKSPACE_LAYOUT_KEY = 'sql-studio.workspace.v1';
export const GET_APP_INFO = 'sql-studio:get-app-info';

export interface AppInfo {
  version: string;
  legacyLayout?: string;
}

export interface DesktopApi {
  getAppInfo(): Promise<AppInfo>;
  connections: ConnectionsApi;
  catalog: CatalogApi;
  editor: EditorApi;
  execution: ExecutionApi;
  grid: GridApi;
  transfer: TransferApi;
  plsql: PlsqlApi;
  tools: ToolsApi;
}

declare global {
  interface Window {
    readonly sqlStudio?: DesktopApi;
  }
}
