import { EventEmitter, once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import type {
  ExecutionOptions, ExecutionPlan, ExecutionProgress, ExecutionResult, SqlBind, SqlCell, SqlSource, StatementResult,
} from '../../shared/execution';
import type { ConnectionManager } from '../connections/connection-manager';
import { closeResultSets, oracleErrorCode, type OracleBinds, type OracleExecuteResult, type OracleSession } from '../connections/oracle-driver';
import { ConnectionError, oracleCompilationError, oracleMessage } from '../errors';
import { isLob, readLob, lobLimit } from '../grid/values';
import type { TableEditor } from '../grid/table-editor';
import type { PlsqlService } from '../plsql/service';
import { packageDefinitionRef } from '../plsql/definition';
import { lockedSelectTable, simpleSelectTable } from '../grid/table-ref';
import { parseSource, type Statement } from './script';
import type { QueryLibrary } from '../tools/library';
import { captureOutput } from '../tools/output';
import { ResultCursor } from '../result-cursor';

export interface ExecutionConstants {
  OUT_FORMAT_ARRAY: number;
  BIND_IN: number;
  BIND_OUT: number;
  BIND_INOUT: number;
  STRING: unknown;
  NUMBER: unknown;
}

interface Job {
  cancelled: boolean;
  progress?: (state: Omit<ExecutionProgress, 'job'>) => void;
  session?: OracleSession;
  breaking?: Promise<void>;
}

interface PreviewBudget {
  rows: number;
  characters: number;
}

const rowLimit = 200;
const textLimit = 1000;
const batchSize = 25;
const productionRead = new Set(['SELECT', 'SAVEPOINT', 'ROLLBACK', 'EXPLAIN']);

export class SqlEngine {
  private readonly jobs = new Map<string, Job>();
  private readonly profiles = new Set<string>();
  private readonly results = new Map<string, { profile: string; session: OracleSession; cursor: ResultCursor<SqlCell[]> }>();

  constructor(
    private readonly sessions: Pick<ConnectionManager, 'withSession'> & Partial<Pick<ConnectionManager, 'isProduction'>>,
    private readonly constants: ExecutionConstants,
    private readonly library?: Pick<QueryLibrary, 'record'>,
    private readonly tableEditor?: Pick<TableEditor, 'openLocked'>,
    private readonly plsql?: Pick<PlsqlService, 'packageDiagnostics'>,
  ) {}

  preview(source: SqlSource, profile?: string): ExecutionPlan {
    return plan(statements(source), !!profile && this.production(profile));
  }

  async run(profileId: string, jobId: string, source: SqlSource, values: SqlBind[], confirmDdl: boolean,
    options: ExecutionOptions = { captureOutput: false, recordHistory: true },
    progress?: (state: ExecutionProgress) => void): Promise<ExecutionResult> {
    const parsed = statements(source);
    const details = plan(parsed, this.production(profileId));
    if (details.implicitCommitLines.length && !confirmDdl) {
      throw new ConnectionError('Confirma el COMMIT implícito antes de ejecutar DDL.');
    }
    if (details.destructiveLines.length && !confirmDdl) {
      throw new ConnectionError('Confirma la operación que puede modificar datos, permisos o la sesión.');
    }
    const provided = new Map(values.map(value => [value.name, value]));
    if (provided.size !== values.length || provided.size !== details.bindNames.length
      || details.bindNames.some(name => !provided.has(name))) {
      throw new ConnectionError('Completa los parámetros bind de la ejecución.');
    }
    if (this.profiles.has(profileId) || this.jobs.has(jobId)) {
      throw new ConnectionError('Ya hay una ejecución activa en esta sesión.');
    }

    const job: Job = { cancelled: false, progress: progress && (state => progress({ job: jobId, ...state })) };
    this.jobs.set(jobId, job);
    this.profiles.add(profileId);
    try {
      const result = await this.sessions.withSession<ExecutionResult>(profileId, async session => {
        for (const [id, entry] of this.results) {
          if (entry.profile !== profileId) continue;
          this.results.delete(id);
          if (entry.session === session) await entry.cursor.close();
        }
        const work = () => this.execute(profileId, session, parsed, provided, job);
        if (!options.captureOutput || job.cancelled) return work();
        const captured = await captureOutput(session, this.constants, work);
        return { ...captured.result, output: captured.output };
      });
      if (options.recordHistory && this.library && result.statements.length && !parsed.some(item => item.sensitive)) {
        const sql = source.mode === 'current' ? source.text.slice(parsed[0].start, parsed[0].end) : source.text;
        try {
          this.library.record({ profile: profileId, sql, elapsedMs: result.elapsedMs,
            status: result.cancelled ? 'cancelled' : result.statements.some(item => item.status === 'error') ? 'error' : 'ok' });
        } catch (error) {
          result.historyWarning = error instanceof ConnectionError ? error.message : 'No se pudo guardar la consulta en el historial local.';
        }
      }
      return result;
    } finally {
      this.profiles.delete(profileId);
      this.jobs.delete(jobId);
    }
  }

  async cancel(jobId: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    job.cancelled = true;
    if (job.session) {
      try {
        job.breaking ??= job.session.break();
        await job.breaking;
      } catch {
        job.breaking = undefined;
        throw new ConnectionError('Oracle no pudo interrumpir la llamada. El script se detendrá al terminar la sentencia actual.');
      }
    }
    return true;
  }

  async cancelAll(): Promise<void> {
    await Promise.allSettled([...this.jobs.keys()].map(id => this.cancel(id)));
  }

  async more(id: string) {
    const result = this.results.get(id);
    if (!result) throw new ConnectionError('La consulta ya no tiene un cursor activo. Vuelve a ejecutarla.');
    try {
      return await this.sessions.withSession(result.profile, async session => {
        if (session !== result.session || this.results.get(id) !== result) {
          throw new ConnectionError('La sesión de la consulta cambió. Vuelve a ejecutarla.');
        }
        try {
          const page = await result.cursor.read(100, 600_000);
          if (!page.more) {
            this.results.delete(id);
            await result.cursor.close();
          }
          return page;
        } catch (error) {
          await result.cursor.close();
          throw error;
        }
      });
    } catch (error) {
      this.results.delete(id);
      throw error;
    }
  }

  async closeResults(id: string): Promise<void> {
    const result = this.results.get(id);
    if (!result) return;
    this.results.delete(id);
    await this.sessions.withSession(result.profile, async session => {
      if (session === result.session) await result.cursor.close();
    }).catch(() => undefined);
  }

  transaction(profileId: string, action: 'commit' | 'rollback', confirmed = false): Promise<StatementResult> {
    if (action === 'commit' && this.production(profileId) && !confirmed) {
      throw new ConnectionError('Confirma el COMMIT en producción.');
    }
    if (this.profiles.has(profileId)) throw new ConnectionError('Espera a que termine la ejecución activa.');
    return this.sessions.withSession(profileId, async session => {
      const started = performance.now();
      const info = { line: 0, verb: action.toUpperCase() };
      try {
        await session[action]();
        return { ...info, elapsedMs: elapsed(started), status: 'ok' };
      } catch (error) {
        return { ...info, elapsedMs: elapsed(started), status: 'error', message: oracleMessage(error) };
      }
    });
  }

  private async execute(
    profileId: string,
    session: OracleSession,
    script: Statement[],
    values: Map<string, SqlBind>,
    job: Job,
  ): Promise<ExecutionResult> {
    const started = performance.now();
    const results: StatementResult[] = [];
    const budget: PreviewBudget = { rows: 600, characters: 750_000 };
    for (const statement of script) {
      if (job.cancelled) break;
      const previous = results.length;
      const definition = statement.verb === 'CREATE' ? packageDefinitionRef(statement.text) : undefined;
      const label = definition ? `${definition.name} · ${definition.kind === 'PACKAGE' ? 'Especificación' : 'Cuerpo'}` : undefined;
      job.progress?.({ completed: results.length, total: script.length, line: statement.line, label });
      const time = performance.now();
      const info = { line: statement.line, verb: statement.verb, implicitCommit: statement.implicitCommit };
      const maxRows = Math.max(1, Math.min(budget.rows, rowLimit) + 1);
      try {
        const binds = this.binds(statement, values);
        const editor = this.tableEditor;
        const locked = editor && script.length === 1 && lockedSelectTable(statement.text);
        const grid = editor && locked && await this.call(session, job, () => editor.openLocked(profileId, session, locked, binds, () => job.cancelled));
        if (grid && !job.cancelled) {
          results.push({ ...info, grid, columns: grid.columns.map(column => column.name),
            elapsedMs: elapsed(time), status: 'ok' });
          continue;
        }
        if (job.cancelled) {
          results.push({ ...info, elapsedMs: elapsed(time), status: 'cancelled' });
          break;
        }
        const streamProfile = script.length === 1 && statement.verb === 'SELECT' ? profileId : undefined;
        const { warning, ...preview } = await this.fetchStatement(session, statement, binds, job, budget, maxRows, streamProfile);
        if (job.cancelled) {
          results.push({ ...info, elapsedMs: elapsed(time), status: 'cancelled' });
          break;
        }
        const diagnostics = definition && this.plsql
          ? await this.readPackageDiagnostics(session, job, statement) : undefined;
        const hasErrors = oracleCompilationError(warning) || diagnostics?.diagnostics.some(item => item.severity === 'ERROR');
        results.push({
          ...info, ...preview, ...diagnostics,
          table: preview.columns && !job.cancelled ? await this.tableRef(session, statement.text) : undefined, elapsedMs: elapsed(time),
          status: job.cancelled ? 'cancelled' : hasErrors ? 'error' : 'ok',
          message: warning ? oracleMessage(warning) : undefined,
          readOnlyReason: locked ? 'Oracle no proporcionó una tabla local con clave primaria o ROWID verificable.' : undefined,
        });
        if (hasErrors) break;
      } catch (error) {
        job.session = undefined;
        const cancelled = oracleErrorCode(error) === 'ORA-01013';
        job.cancelled ||= cancelled;
        const diagnostics = !cancelled && definition && oracleCompilationError(error)
          ? await this.readPackageDiagnostics(session, job, statement) : undefined;
        results.push({ ...info, ...diagnostics, elapsedMs: elapsed(time), status: cancelled ? 'cancelled' : 'error', message: oracleMessage(error) });
        break;
      } finally {
        job.session = undefined;
        await job.breaking?.catch(() => undefined);
        const finished = results.length > previous ? results.at(-1) : undefined;
        if (finished && job.progress) {
          const { line, verb, status, elapsedMs, message, implicitCommit, diagnostics, objectLabel } = finished;
          job.progress({ completed: results.length, total: script.length, line, label,
            finished: { line, verb, status, elapsedMs, message, implicitCommit, diagnostics, objectLabel } });
        }
      }
    }
    return { elapsedMs: elapsed(started), statements: results, cancelled: job.cancelled };
  }

  private async readPackageDiagnostics(session: OracleSession, job: Job, statement: Statement) {
    if (!this.plsql || job.cancelled) return undefined;
    try {
      const plsql = this.plsql;
      return await this.call(session, job, () => plsql.packageDiagnostics(session, statement.text, statement.line));
    } catch {
      return undefined;
    }
  }

  private production(profileId: string): boolean {
    return this.sessions.isProduction?.(profileId) ?? false;
  }

  private async call<T>(session: OracleSession, job: Job, request: () => Promise<T>): Promise<T> {
    job.session = session;
    try {
      return await request();
    } finally {
      job.session = undefined;
      await job.breaking?.catch(() => undefined);
    }
  }

  private async fetchStatement(
    session: OracleSession, statement: Statement, binds: OracleBinds, job: Job, budget: PreviewBudget, maxRows: number,
    streamProfile?: string,
  ): Promise<Pick<StatementResult, 'columns' | 'rows' | 'rowsAffected' | 'truncated' | 'outBinds' | 'cursorId'> & { warning?: unknown }> {
    const result = await this.call(session, job, () => session.execute<unknown[]>(statement.text, binds, {
      autoCommit: false, outFormat: this.constants.OUT_FORMAT_ARRAY, maxRows,
      resultSet: true, fetchArraySize: batchSize, prefetchRows: 0,
    }));
    const cursor = result.resultSet;
    const warning = result.warning;
    if (cursor && streamProfile && result.metaData && !result.implicitResults?.length) {
      const reader = new ResultCursor(cursor, async rows => (await summarize({ metaData: result.metaData, rows },
        { rows: rows.length, characters: Infinity }, rows.length)).rows ?? []);
      let cursorId: string | undefined;
      try {
        const page = await this.call(session, job, () => reader.read(maxRows - 1, budget.characters, () => job.cancelled));
        if (page.more) {
          if (this.results.size >= 8) {
            const oldest = this.results.keys().next().value;
            if (oldest) void this.closeResults(oldest);
          }
          cursorId = randomUUID();
          this.results.set(cursorId, { profile: streamProfile, session, cursor: reader });
        }
        return { rows: page.rows, columns: result.metaData.map(column => column.name), truncated: page.more, cursorId, warning };
      } finally {
        if (!cursorId) await closeResultSets(result);
      }
    }
    try {
      if (!cursor) {
        return { ...await summarize(result, budget, maxRows - 1), warning };
      }
      const preview = await summarize({ ...result, rows: [] }, budget, maxRows - 1);
      let fetched = 0;
      while (!job.cancelled && fetched < maxRows && !preview.truncated) {
        const count = Math.min(batchSize, maxRows - fetched);
        const rows = await this.call(session, job, () => cursor.getRows(count));
        if (!rows.length) break;
        const accepted = job.cancelled ? 0 : maxRows - 1 - fetched;
        const batch = await this.call(session, job, () => summarize({ metaData: result.metaData, rows }, budget, accepted));
        for (const row of batch.rows ?? []) preview.rows?.push(row);
        preview.truncated ||= batch.truncated;
        fetched += rows.length;
        if (rows.length < count) break;
      }
      return { ...preview, warning };
    } finally {
      await closeResultSets(result);
    }
  }

  private async tableRef(session: OracleSession, sql: string) {
    const table = simpleSelectTable(sql);
    if (!table || table.owner) return table;
    try {
      const result = await session.execute<[string]>(
        "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM sys.dual",
        {}, { outFormat: this.constants.OUT_FORMAT_ARRAY, maxRows: 1, autoCommit: false },
      );
      const owner = result.rows?.[0]?.[0];
      return typeof owner === 'string' && owner ? { ...table, owner } : undefined;
    } catch {
      return undefined;
    }
  }

  private binds(statement: Statement, values: Map<string, SqlBind>): OracleBinds {
    return Object.fromEntries(statement.bindNames.map(name => {
      const bind = values.get(name)!;
      const type = bind.type === 'number' ? this.constants.NUMBER : this.constants.STRING;
      const dir = bind.direction === 'in' ? this.constants.BIND_IN
        : bind.direction === 'out' ? this.constants.BIND_OUT : this.constants.BIND_INOUT;
      return [name, {
        dir, type,
        ...(bind.direction !== 'out' ? { val: bind.type === 'null' ? null : bind.value } : {}),
        ...(bind.direction !== 'in' && bind.type === 'text' ? { maxSize: 32767 } : {}),
      }];
    }));
  }
}

function statements(source: SqlSource): Statement[] {
  const parsed = parseSource(source);
  if (!parsed.length) throw new ConnectionError('No hay sentencias SQL para ejecutar.');
  return parsed;
}

function plan(script: Statement[], production: boolean): ExecutionPlan {
  return {
    count: script.length,
    production,
    destructiveLines: script.filter(statement => statement.destructive
      || (production && !statement.implicitCommit && !productionRead.has(statement.verb))).map(statement => statement.line),
    bindNames: [...new Set(script.flatMap(statement => statement.bindNames))],
    implicitCommitLines: script.filter(statement => statement.implicitCommit).map(statement => statement.line),
  };
}

function elapsed(start: number): number {
  return Math.round(performance.now() - start);
}

async function summarize(result: OracleExecuteResult<unknown[]>, budget: PreviewBudget, limit: number):
Promise<Pick<StatementResult, 'columns' | 'rows' | 'rowsAffected' | 'truncated' | 'outBinds'>> {
  const lobs = new Set<EventEmitter & { destroy(): void; closed?: boolean }>();
  const cell = (value: unknown): SqlCell => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'object' && value instanceof EventEmitter && 'destroy' in value
      && typeof value.destroy === 'function' && 'getData' in value) {
      lobs.add(value as EventEmitter & { destroy(): void; closed?: boolean });
      return '[LOB]';
    }
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (Buffer.isBuffer(value)) return `0x${value.subarray(0, 120).toString('hex')}${value.length > 120 ? '…' : ''}`;
    if (typeof value === 'string') return value.length > textLimit ? `${value.slice(0, textLimit)}…` : value;
    return typeof value === 'bigint' ? String(value) : '[Valor Oracle]';
  };
  try {
    let columns: string[] | undefined;
    let rows: SqlCell[][] | undefined;
    let truncated = false;
    if (result.rows && result.metaData) {
      columns = result.metaData.map(column => column.name);
      rows = [];
      let seen = 0;
      for (const raw of result.rows) {
        const row = raw.map(cell);
        if (seen < limit && budget.rows > 0 && budget.characters > 0) {
          for (const [index, value] of raw.entries()) {
            if (!isLob(value) || value.length > lobLimit) continue;
            try {
              const contents = await readLob(value);
              row[index] = contents === null ? null : cell(contents);
            } catch {
              row[index] = '[LOB no disponible]';
            }
          }
        }
        const size = row.reduce<number>((total, value) => total + cellSize(value), 0);
        if (seen++ < limit && budget.rows > 0 && budget.characters >= size) {
          rows.push(row);
          budget.rows--;
          budget.characters -= size;
        } else {
          truncated = true;
        }
      }
    }
    const outBinds = result.outBinds && Object.fromEntries(Object.entries(result.outBinds).flatMap(([name, raw]) => {
      const value = Array.isArray(raw) ? raw.slice(0, rowLimit).map(cell) : cell(raw);
      const size = (Array.isArray(value) ? value.reduce<number>((total, item) => total + cellSize(item), 0) : cellSize(value))
        + Buffer.byteLength(name);
      if (size > budget.characters) {
        truncated = true;
        return [];
      }
      budget.characters -= size;
      return [[name, value]];
    }));
    return { columns, rows, rowsAffected: result.rowsAffected, truncated, outBinds };
  } finally {
    await Promise.allSettled([...lobs].map(async lob => {
      if (lob.closed) return;
      const done = once(lob, 'close');
      lob.destroy();
      await done;
    }));
  }
}

function cellSize(value: SqlCell): number {
  return (typeof value === 'string' ? Buffer.byteLength(value) : 16) + 4;
}
