import { performance } from 'node:perf_hooks';
import type {
  CompilePhase, CompileResult, PlsqlDiagnostic, PlsqlRef, PlsqlSource, Routine, RoutineArgument, RoutineDetails, RoutineResult, RoutineValue,
} from '../../shared/plsql';
import type { ConnectionManager } from '../connections/connection-manager';
import { closeResultSets, describeOracleError, oracleErrorCode, type OracleBinds, type OracleSession } from '../connections/oracle-driver';
import { ConnectionError } from '../connections/validation';
import type { GridConstants } from '../grid/values';
import { compileDefinition, definitionHeader, packageDefinitionRef, revision } from './definition';
import { packageRoutines } from '../../shared/oracle-routines';
import * as queries from './queries';
import { oracleCompilationError, oracleMessage } from '../errors';
import { captureOutput, type OutputConstants } from '../tools/output';
import { compileCall, scalarTypes } from './routine';

interface Driver extends GridConstants, OutputConstants {}

interface ArgRow {
  id: number;
  name: string | null;
  position: number;
  type: string | null;
  direction: string;
  defaulted: string;
  typeOwner: string | null;
  typeName?: string | null;
}

export class PlsqlService {
  constructor(private readonly sessions: Pick<ConnectionManager, 'withSession'> & Partial<Pick<ConnectionManager, 'isProduction'>>, private readonly driver: Driver) {}

  load(profile: string, ref: PlsqlRef): Promise<PlsqlSource> {
    return this.use(profile, session => this.readSource(session, ref));
  }

  async packageDiagnostics(session: OracleSession, sql: string, line: number): Promise<{ objectLabel: string; diagnostics: PlsqlDiagnostic[] } | undefined> {
    const target = packageDefinitionRef(sql);
    if (!target) return undefined;
    const schema = target.owner ? undefined : await session.execute<[string]>(
      "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM sys.dual", {},
      { outFormat: this.driver.OUT_FORMAT_ARRAY, maxRows: 1, autoCommit: false },
    );
    const owner = target.owner ?? schema?.rows?.[0]?.[0];
    if (!owner) return undefined;
    const ref = { owner, name: target.name, kind: target.kind };
    const objectLabel = `${owner}.${target.name} · ${target.kind === 'PACKAGE BODY' ? 'Cuerpo' : 'Especificación'}`;
    const diagnostics = await this.rows<PlsqlDiagnostic>(session, queries.errors, ref, 2000);
    if (!diagnostics.length) return { objectLabel, diagnostics };
    const source = await this.readSource(session, ref, false).catch(() => undefined);
    const labeled = source?.editable ? labelNearbyRoutines(source.source, diagnostics) : diagnostics;
    return { objectLabel, diagnostics: labeled.map(item => item.line > 0
      ? { ...item, editorLine: line + target.lineOffset + item.line - 1 } : item) };
  }

  compile(profile: string, ref: PlsqlRef, saved: string, text: string, confirmed: boolean,
    progress?: (phase: CompilePhase) => void): Promise<CompileResult> {
    if (!confirmed) throw new ConnectionError('Confirma el COMMIT implícito antes de compilar.');
    return this.use(profile, async session => {
      progress?.('checking');
      const before = await this.readSource(session, ref, false);
      if (!before.editable) throw new ConnectionError('La definición es de solo lectura.');
      if (before.revision !== saved) throw new ConnectionError('Oracle tiene una versión más reciente. Recarga el objeto antes de compilar.');
      let editionable: 'Y' | 'N' | undefined;
      try {
        const rows = await this.rows<{ editionable?: 'Y' | 'N' }>(session, queries.editionable, { ...ref }, 1);
        editionable = rows[0]?.editionable;
      } catch (error) {
        if (oracleErrorCode(error) !== 'ORA-00904') throw error;
        // Servers without ALL_OBJECTS.EDITIONABLE use the declaration's default.
      }
      const sql = compileDefinition(text, ref, editionable);
      const started = performance.now();
      progress?.('compiling');
      try {
        await session.execute(sql, {}, this.options(1));
      } catch (error) {
        if (!oracleCompilationError(error)) {
          return { elapsedMs: elapsed(started), error: oracleMessage(error) };
        }
      }

      progress?.('reading');
      try {
        const object = await this.readSource(session, ref);
        return { object, elapsedMs: elapsed(started) };
      } catch (error) {
        return { elapsedMs: elapsed(started), error: `Oracle recibió el DDL, pero no se pudo volver a leer el objeto. ${oracleMessage(error)}` };
      }
    });
  }

  routines(profile: string, ref: PlsqlRef): Promise<Routine[]> {
    return this.use(profile, session => this.readRoutines(session, ref));
  }

  routineDetails(profile: string, ref: PlsqlRef): Promise<RoutineDetails> {
    if (ref.kind !== 'PROCEDURE' && ref.kind !== 'FUNCTION') throw new ConnectionError('Selecciona una función o un procedimiento independiente.');
    return this.use(profile, async session => {
      const rows = await this.rows<ArgRow>(session, queries.argumentsByObject, { ...ref }, 1001);
      if (rows.length > 1000) throw new ConnectionError('La rutina supera el límite de parámetros visibles.');
      const result = ref.kind === 'FUNCTION' ? rows.find(row => row.position === 0) : undefined;
      const argumentsList = rows.filter(row => row.position > 0).map(row => ({ ...routineArgument(row), type: argumentType(row) }));
      return { arguments: argumentsList, returnType: result ? argumentType(result) : undefined };
    });
  }

  invoke(profile: string, ref: PlsqlRef, id: number, signature: string, values: RoutineValue[], capture = false, confirmed = false): Promise<RoutineResult> {
    if (this.sessions.isProduction?.(profile) && !confirmed) {
      throw new ConnectionError('Confirma la ejecución del procedimiento en producción.');
    }
    return this.use(profile, async session => {
      const routines = await this.readRoutines(session, ref);
      const routine = routines.find(item => item.id === id);
      if (!routine || routine.signature !== signature) throw new ConnectionError('La firma ya no está disponible. Vuelve a abrir la lista de procedimientos.');
      const call = compileCall(ref, routine, routines, values, this.driver);
      const started = performance.now();
      const work = async () => {
        const result = await session.execute(call.sql, call.binds, { ...this.options(1), resultSet: true });
        await closeResultSets(result);
        return result;
      };
      const captured = capture ? await captureOutput(session, this.driver, work) : undefined;
      const result = captured ? captured.result : await work();
      return {
        elapsedMs: elapsed(started),
        output: captured?.output,
        outputs: call.outputs.map(output => {
          const value = result.outBinds?.[output.key];
          return { name: output.name, value: value == null ? null : String(value) };
        }),
      };
    });
  }

  private async readSource(session: OracleSession, ref: PlsqlRef, diagnostics = true): Promise<PlsqlSource> {
    const lines = await this.rows<{ line: number; text: string | null }>(session, queries.source, { ...ref }, 20_001);
    if (!lines.length) throw new ConnectionError('ALL_SOURCE no devuelve código visible para este objeto.');
    if (lines.length > 20_000) throw new ConnectionError('El fuente supera el límite de líneas del editor.');
    const source = lines.map(({ text }, index) => {
      const code = text ?? '';
      return index === lines.length - 1 || /[\r\n]$/.test(code) ? code : code + '\n';
    }).join('');
    if (Buffer.byteLength(source) > 2 * 1024 * 1024) throw new ConnectionError('El fuente supera los 2 MiB del editor.');
    let editable = true;
    try { editable = !definitionHeader(source, ref).wrapped; }
    catch { editable = false; }
    const status = (await this.rows<{ status: string }>(session, queries.status, { ...ref }, 1))[0]?.status ?? 'UNKNOWN';
    const items = diagnostics ? await this.rows<PlsqlDiagnostic>(session, queries.errors, { ...ref }, 2000) : [];
    const packageSource = ref.kind === 'PACKAGE' || ref.kind === 'PACKAGE BODY';
    return { source, revision: revision(source), editable, status,
      diagnostics: editable && packageSource ? labelNearbyRoutines(source, items) : items };
  }

  private async readRoutines(session: OracleSession, ref: PlsqlRef): Promise<Routine[]> {
    if (!['PACKAGE', 'PACKAGE BODY', 'PROCEDURE'].includes(ref.kind)) {
      throw new ConnectionError('Selecciona un procedimiento o un paquete.');
    }
    const binds = { ...ref, kind: ref.kind === 'PROCEDURE' ? 'PROCEDURE' : 'PACKAGE' };
    const items = await this.rows<Pick<Routine, 'id' | 'name' | 'overload'>>(session, queries.routines, binds, 1001);
    const args = await this.rows<ArgRow>(session, queries.argumentsByObject, binds, 10_001);
    if (items.length > 1000 || args.length > 10_000) throw new ConnectionError('El paquete supera el límite de firmas visibles.');
    const groups = new Map<number, ArgRow[]>();
    for (const arg of args) {
      const group = groups.get(arg.id);
      if (group) group.push(arg);
      else groups.set(arg.id, [arg]);
    }
    return items.flatMap(item => {
      const metadata = groups.get(item.id) ?? [];
      // Older releases represent a no-argument procedure with a null placeholder at position zero.
      if (metadata.some(arg => arg.position === 0 && arg.type !== null)) return [];
      const argumentsList = metadata.filter(arg => arg.position > 0).map(routineArgument);
      return [{ ...item, signature: revision(JSON.stringify([item, argumentsList])), arguments: argumentsList, executable: argumentsList.length <= 128 && argumentsList.every(item => item.supported) }];
    });
  }

  private options(maxRows: number) {
    return { outFormat: this.driver.OUT_FORMAT_OBJECT, maxRows, autoCommit: false };
  }

  private async rows<Row>(session: OracleSession, query: string, binds: OracleBinds, max: number): Promise<Row[]> {
    return (await session.execute<Row>(query, binds, this.options(max))).rows ?? [];
  }

  private async use<T>(profile: string, work: (session: OracleSession) => Promise<T>): Promise<T> {
    try { return await this.sessions.withSession(profile, work); }
    catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw new ConnectionError(oracleMessage(error));
    }
  }
}

function labelNearbyRoutines(source: string, diagnostics: PlsqlDiagnostic[]): PlsqlDiagnostic[] {
  if (!diagnostics.some(item => item.line > 0)) return diagnostics;
  const starts = [0];
  for (const newline of source.matchAll(/\r\n|\r|\n/g)) starts.push(newline.index + newline[0].length);
  const routines = packageRoutines(source).reverse();
  return diagnostics.map(item => {
    const start = starts[item.line - 1];
    if (start === undefined) return item;
    const offset = start + Math.max(0, item.column - 1);
    const nearby = routines.find(routine => routine.offset <= offset);
    return nearby ? { ...item, nearbyRoutine: nearby.name } : item;
  });
}

function argumentType(arg: ArgRow): string {
  return arg.typeOwner && arg.typeName ? `${arg.typeOwner}.${arg.typeName}` : arg.type || 'DESCONOCIDO';
}

function routineArgument(arg: ArgRow): RoutineArgument {
  const type = (arg.type ?? '').replace(/^TIMESTAMP\([0-9]+\)$/, 'TIMESTAMP');
  return {
    name: arg.name ?? '', position: arg.position, type: type || 'DESCONOCIDO',
    direction: arg.direction === 'IN/OUT' || arg.direction === 'IN OUT' ? 'IN OUT' : arg.direction === 'OUT' ? 'OUT' : 'IN',
    defaulted: arg.defaulted === 'Y',
    supported: !!arg.name && !arg.typeOwner && Object.hasOwn(scalarTypes, type) && ['IN', 'OUT', 'IN/OUT', 'IN OUT'].includes(arg.direction),
  };
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}
