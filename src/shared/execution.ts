import type { DbmsOutput } from './tools';
import type { TableGrid, TableRef } from './grid';
import type { ConnectionResult } from './connections';

export const EXECUTION_CHANNELS = {
  preview: 'execution:preview',
  run: 'execution:run',
  cancel: 'execution:cancel',
  transaction: 'execution:transaction',
} as const;

export interface SqlSource {
  text: string;
  mode: 'current' | 'selection' | 'script';
  cursor: number;
  firstLine: number;
}

export interface ExecutionPlan {
  count: number;
  bindNames: string[];
  implicitCommitLines: number[];
  destructiveLines: number[];
  production: boolean;
}

export interface SqlBind {
  name: string;
  type: 'text' | 'number' | 'null';
  direction: 'in' | 'out' | 'inout';
  value?: string | number;
}

export type SqlCell = string | number | boolean | null;

export interface StatementResult {
  line: number;
  verb: string;
  elapsedMs: number;
  status: 'ok' | 'error' | 'cancelled';
  rowsAffected?: number;
  columns?: string[];
  table?: TableRef;
  grid?: TableGrid;
  readOnlyReason?: string;
  rows?: SqlCell[][];
  truncated?: boolean;
  outBinds?: Record<string, SqlCell | SqlCell[]>;
  message?: string;
  implicitCommit?: boolean;
}

export interface ExecutionOptions {
  captureOutput: boolean;
  recordHistory: boolean;
}

export interface ExecutionResult {
  output?: DbmsOutput;
  historyWarning?: string;
  elapsedMs: number;
  statements: StatementResult[];
  cancelled: boolean;
}

export interface ExecutionApi {
  preview(source: SqlSource, profile?: string): Promise<ConnectionResult<ExecutionPlan>>;
  run(profile: string, job: string, source: SqlSource, binds: SqlBind[], confirmDdl: boolean, options?: ExecutionOptions): Promise<ConnectionResult<ExecutionResult>>;
  cancel(job: string): Promise<ConnectionResult<boolean>>;
  transaction(profile: string, action: 'commit' | 'rollback', confirmed?: boolean): Promise<ConnectionResult<StatementResult>>;
}
