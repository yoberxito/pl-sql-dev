import type { ConnectionResult } from './connections';

export const GRID_CHANNELS = {
  open: 'grid:open',
  refresh: 'grid:refresh',
  apply: 'grid:apply',
  readClipboard: 'grid:read-clipboard',
  writeClipboard: 'grid:write-clipboard',
} as const;

export interface TableRef { owner?: string; name: string }
export type CellType = 'text' | 'number' | 'date' | 'timestamp' | 'clob' | 'blob' | 'other';
export type TableValue = string | null;
export interface TableColumn {
  name: string;
  oracleType: string;
  type: CellType;
  writable: boolean;
  key: boolean;
  nullable: boolean;
}
export interface TableRow {
  id: string;
  values: TableValue[];
  unavailable: number[];
  deletable: boolean;
}
export interface TableGrid {
  id: string;
  owner: string;
  name: string;
  columns: TableColumn[];
  rows: TableRow[];
  identity: 'PK' | 'ROWID';
  truncated: boolean;
}
export interface CellChange { column: number; value: TableValue }
export type RowChange =
  | { action: 'insert'; values: CellChange[] }
  | { action: 'update'; row: string; values: CellChange[] }
  | { action: 'delete'; row: string };
export interface GridApi {
  open(profile: string, table: TableRef): Promise<ConnectionResult<TableGrid>>;
  refresh(grid: string): Promise<ConnectionResult<TableGrid>>;
  apply(grid: string, changes: RowChange[], confirmed: boolean): Promise<ConnectionResult<number>>;
  readClipboard(): Promise<ConnectionResult<string>>;
  writeClipboard(text: string): Promise<ConnectionResult<void>>;
}
