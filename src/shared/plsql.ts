import type { DbmsOutput } from './tools';
import type { ConnectionResult } from './connections';

export const PLSQL_KINDS = ['PACKAGE', 'PACKAGE BODY', 'PROCEDURE', 'FUNCTION', 'TRIGGER'] as const;
export type PlsqlKind = typeof PLSQL_KINDS[number];

export const PLSQL_CHANNELS = {
  load: 'plsql:load', compile: 'plsql:compile', compileProgress: 'plsql:compile-progress', routines: 'plsql:routines',
  routineDetails: 'plsql:routine-details', invoke: 'plsql:invoke',
} as const;

export interface PlsqlRef { owner: string; name: string; kind: PlsqlKind }
export interface PlsqlTab { profile: string; object: PlsqlRef; revision: string; editable: boolean }
export interface PlsqlDiagnostic {
  line: number;
  column: number;
  severity: 'ERROR' | 'WARNING';
  message: string;
  nearbyRoutine?: string;
  editorLine?: number;
}
export interface PlsqlSource {
  source: string;
  revision: string;
  editable: boolean;
  status: string;
  diagnostics: PlsqlDiagnostic[];
}
export interface CompileResult { object?: PlsqlSource; elapsedMs: number; error?: string }
export type CompilePhase = 'checking' | 'compiling' | 'reading';
export interface CompileProgress { job: string; phase: CompilePhase }
export interface RoutineArgument {
  name: string;
  position: number;
  type: string;
  direction: 'IN' | 'OUT' | 'IN OUT';
  defaulted: boolean;
  supported: boolean;
}
export interface Routine {
  id: number;
  name: string;
  overload: string | null;
  signature: string;
  arguments: RoutineArgument[];
  executable: boolean;
}
export interface RoutineDetails { arguments: RoutineArgument[]; returnType?: string }
export interface RoutineValue { position: number; value: string | null; useDefault: boolean }
export interface RoutineResult {
  output?: DbmsOutput;
  elapsedMs: number;
  outputs: Array<{ name: string; value: string | null }>;
}
export interface PlsqlApi {
  load(profile: string, object: PlsqlRef): Promise<ConnectionResult<PlsqlSource>>;
  compile(profile: string, object: PlsqlRef, revision: string, source: string, confirmed: boolean, job?: string): Promise<ConnectionResult<CompileResult>>;
  onCompileProgress(listener: (progress: CompileProgress) => void): () => void;
  routines(profile: string, object: PlsqlRef): Promise<ConnectionResult<Routine[]>>;
  routineDetails(profile: string, object: PlsqlRef): Promise<ConnectionResult<RoutineDetails>>;
  invoke(profile: string, object: PlsqlRef, id: number, signature: string, values: RoutineValue[], captureOutput?: boolean, confirmed?: boolean): Promise<ConnectionResult<RoutineResult>>;
}

export function isPlsqlKind(value: unknown): value is PlsqlKind {
  return PLSQL_KINDS.some(kind => kind === value);
}
