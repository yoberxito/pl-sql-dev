import type { ConnectionResult } from './connections';
import type { SqlCell } from './execution';
import type { CellType, TableRef } from './grid';

export const TRANSFER_CHANNELS = {
  open: 'transfer:open', sheet: 'transfer:sheet', target: 'transfer:target',
  preview: 'transfer:preview', apply: 'transfer:apply', save: 'transfer:save',
} as const;

export type CsvDelimiter = ',' | ';' | '\t';
export interface ImportFile { id: string; name: string; sheets: string[] }
export interface SourceSheet { columns: string[]; count: number; samples: Array<{ row: number; values: Array<string | null> }> }
export interface ImportColumn { name: string; type: CellType; oracleType: string; nullable: boolean }
export interface ImportTarget { owner: string; name: string; columns: ImportColumn[] }
export interface ImportMapping { column: string; source: number }
export interface ImportRequest {
  file: string; profile: string; sheet: string; header: boolean; table: TableRef; mapping: ImportMapping[];
}
export interface ImportError { row: number; column?: string; message: string }
export interface ImportPlan {
  id: string; target: ImportTarget; valid: number; invalid: number; errors: ImportError[];
  samples: Array<{ row: number; values: Array<string | null> }>; labels: string[];
}
export interface ImportReport {
  applied: number; invalid: number; failed: number; rolledBack: boolean; errors: ImportError[]; message?: string;
}
export type ImportPolicy = 'atomic' | 'valid';
export type ExportFormat = 'xlsx' | 'csv' | 'json' | 'insert' | 'create';
export interface ExportData {
  format: ExportFormat;
  table?: TableRef;
  columns: Array<{ name: string; type?: CellType }>;
  rows: SqlCell[][];
}
export interface TransferApi {
  open(delimiter: CsvDelimiter): Promise<ConnectionResult<ImportFile | null>>;
  sheet(file: string, sheet: string, header: boolean): Promise<ConnectionResult<SourceSheet>>;
  target(profile: string, table: TableRef): Promise<ConnectionResult<ImportTarget>>;
  preview(request: ImportRequest): Promise<ConnectionResult<ImportPlan>>;
  apply(plan: string, policy: ImportPolicy, confirmed: boolean): Promise<ConnectionResult<ImportReport>>;
  save(data: ExportData): Promise<ConnectionResult<boolean>>;
}
