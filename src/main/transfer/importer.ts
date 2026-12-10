import { randomUUID } from 'node:crypto';
import type { ImportColumn, ImportError, ImportPlan, ImportPolicy, ImportReport, ImportRequest, ImportTarget } from '../../shared/transfer';
import type { TableRef } from '../../shared/grid';
import type { ConnectionManager } from '../connections/connection-manager';
import { oracleMessage } from '../errors';
import { describeOracleError, type OracleBatchValue, type OracleSession } from '../connections/oracle-driver';
import { ConnectionError } from '../connections/validation';
import { heapTable, tableColumns } from '../grid/metadata';
import { bindExpression, category, quoteIdentifier, valueBind, type GridConstants } from '../grid/values';
import type { ImportFiles, SourceCell } from './source';

interface TableInfo { owner: string; name: string; objectId: number; lastDdl: string }
interface Column extends ImportColumn {
  precision?: number | null;
  scale?: number | null;
  byteLength?: number;
  charLength?: number;
  charUsed?: string | null;
}
interface PreparedRow { row: number; binds: Record<string, OracleBatchValue> }
interface Prepared {
  session: OracleSession;
  profile: string;
  table: TableInfo;
  rows: PreparedRow[];
  columns: Column[];
  plan: ImportPlan;
}

const errorLimit = 5000;
const batchSize = 200;

export class TableImporter {
  private readonly plans = new Map<string, Prepared>();
  private readonly active = new Set<string>();

  constructor(
    private readonly sessions: Pick<ConnectionManager, 'withSession'>,
    private readonly files: ImportFiles,
    private readonly driver: GridConstants,
  ) {}

  target(profile: string, ref: TableRef): Promise<ImportTarget> {
    return this.use(profile, async session => (await this.definition(session, ref)).target);
  }

  preview(request: ImportRequest): Promise<ImportPlan> {
    return this.use(request.profile, async session => {
      const sheet = this.files.get(request.file, request.sheet);
      const source = sheet.rows.slice(Number(request.header));
      if (!source.length || source.length > 50_000) throw new ConnectionError('La importación admite entre 1 y 50 000 filas.');
      const { table, target, columns: available } = await this.definition(session, request.table);
      const names = new Set<string>();
      const columns = request.mapping.map(mapping => {
        if (names.has(mapping.column) || mapping.source >= sheet.width) throw new ConnectionError('El mapeo contiene una columna duplicada o inexistente.');
        names.add(mapping.column);
        const column = available.find(item => item.name === mapping.column);
        if (!column) throw new ConnectionError('El mapeo incluye una columna de solo lectura o inexistente.');
        return column;
      });
      const rows: PreparedRow[] = [];
      const errors: ImportError[] = [];
      const samples: ImportPlan['samples'] = [];
      let invalid = 0;
      for (const data of source) {
        const entries: Array<[string, OracleBatchValue]> = [];
        const display: Array<string | null> = [];
        let failed = false;
        for (const [index, column] of columns.entries()) {
          const cell = data.values[request.mapping[index].source] ?? null;
          try {
            const value = inputValue(cell, column);
            const bound = valueBind(column.type, `v${index}`, value, this.driver).bind.val ?? null;
            checkNumber(bound, column);
            entries.push([`v${index}`, bound]);
            display.push(value?.slice(0, 500) ?? null);
          } catch (error) {
            failed = true;
            const message = error instanceof ConnectionError ? error.message : 'Valor incompatible.';
            display.push(`Error: ${message}`);
            if (errors.length < errorLimit) errors.push({ row: data.row, column: column.name, message });
          }
        }
        if (samples.length < 12) samples.push({ row: data.row, values: display });
        if (failed) invalid++;
        else rows.push({ row: data.row, binds: Object.fromEntries(entries) });
      }
      const plan = { id: randomUUID(), target, valid: rows.length, invalid, errors, samples, labels: columns.map(column => column.name) };
      if (this.plans.size >= 4) this.plans.delete(this.plans.keys().next().value!);
      this.plans.set(plan.id, { session, profile: request.profile, table, rows, columns, plan });
      return plan;
    });
  }

  async apply(id: string, policy: ImportPolicy, confirmed: boolean): Promise<ImportReport> {
    if (!confirmed) throw new ConnectionError('Confirma la importación antes de escribir en Oracle.');
    const prepared = this.plans.get(id);
    if (!prepared || this.active.has(id)) throw new ConnectionError('La vista previa venció o ya se está aplicando.');
    this.active.add(id);
    try {
      return await this.use(prepared.profile, async session => {
        if (this.plans.get(id) !== prepared || session !== prepared.session) {
          throw new ConnectionError('La sesión cambió. Valida nuevamente la importación.');
        }
        const actual = await this.definition(session, prepared.table);
        if (actual.table.objectId !== prepared.table.objectId || actual.table.lastDdl !== prepared.table.lastDdl) {
          throw new ConnectionError('La tabla cambió. Revisa el mapeo y valida de nuevo.');
        }
        const report: ImportReport = { applied: 0, invalid: prepared.plan.invalid, failed: 0, rolledBack: false, errors: [...prepared.plan.errors] };
        if (!prepared.rows.length || (policy === 'atomic' && report.invalid)) {
          return { ...report, message: 'No se escribió ninguna fila. Revisa los errores o elige aplicar solo las filas válidas.' };
        }
        this.plans.delete(id);
        return this.write(session, prepared, policy, report);
      });
    } finally {
      this.active.delete(id);
    }
  }

  private async write(session: OracleSession, prepared: Prepared, policy: ImportPolicy, report: ImportReport): Promise<ImportReport> {
    const { table, columns, rows } = prepared;
    const target = `${quoteIdentifier(table.owner)}.${quoteIdentifier(table.name)}`;
    const sql = `INSERT INTO ${target} (${columns.map(column => quoteIdentifier(column.name)).join(', ')}) VALUES (${columns.map((column, index) => bindExpression(column.type, `v${index}`)).join(', ')})`;
    const savepoint = `SSI_${randomUUID().replaceAll('-', '').slice(0, 22)}`;
    const options = { outFormat: this.driver.OUT_FORMAT_ARRAY, maxRows: 1, autoCommit: false };
    await session.execute(`SAVEPOINT ${savepoint}`, {}, options);
    try {
      for (const batch of batches(rows, columns)) {
        const bindDefs = Object.fromEntries(columns.map((column, index) => {
          const name = `v${index}`;
          const type = valueBind(column.type, name, null, this.driver).bind.type;
          const maxSize = Math.max(1, ...batch.map(row => valueBytes(row.binds[name])));
          return [name, { type, maxSize }];
        }));
        const result = await session.executeMany(sql, batch.map(row => row.binds), {
          autoCommit: false, batchErrors: true, bindDefs,
        });
        const failures = result.batchErrors ?? [];
        if (failures.some(error => !Number.isInteger(error.offset) || error.offset < 0 || error.offset >= batch.length)) {
          throw new ConnectionError('Oracle devolvió una posición de error de lote inválida.');
        }
        report.failed += new Set(failures.map(error => error.offset)).size;
        for (const error of failures) {
          if (report.errors.length < errorLimit) {
            report.errors.push({ row: batch[error.offset].row, message: oracleMessage(error) });
          }
        }
        report.applied += result.rowsAffected ?? batch.length - new Set(failures.map(error => error.offset)).size;
      }
    } catch (error) {
      await rollback(session, savepoint, options);
      return { ...report, applied: 0, rolledBack: true, message: `El lote se revirtió: ${oracleMessage(error)}` };
    }
    if (policy === 'atomic' && report.failed) {
      await rollback(session, savepoint, options);
      return { ...report, applied: 0, rolledBack: true, message: 'Oracle rechazó filas y se revirtió toda la importación.' };
    }
    return report;
  }

  private async definition(session: OracleSession, ref: TableRef): Promise<{ table: TableInfo; target: ImportTarget; columns: Column[] }> {
    const options = { outFormat: this.driver.OUT_FORMAT_OBJECT, maxRows: 1001, autoCommit: false };
    const table = (await session.execute<TableInfo>(heapTable, { owner: ref.owner ?? '', name: ref.name }, options)).rows?.[0];
    if (!table) throw new ConnectionError('Selecciona una tabla local visible para la sesión.');
    const result = await session.execute<{
      name: string; oracleType: string; nullable: string; virtual: 'YES' | 'NO';
      precision?: number | null; scale?: number | null; byteLength?: number; charLength?: number; charUsed?: string | null;
    }>(tableColumns, { owner: table.owner, name: table.name }, options);
    const columns: Column[] = (result.rows ?? [])
      .filter(info => info.virtual === 'NO' && category(info.oracleType) !== 'other')
      .map(info => ({ ...info, type: category(info.oracleType), nullable: info.nullable === 'Y' }));
    if (!columns.length) throw new ConnectionError('La tabla no tiene columnas compatibles para importar.');
    return { table, columns, target: { owner: table.owner, name: table.name, columns: columns.map(
      ({ name, type, oracleType, nullable }) => ({ name, type, oracleType, nullable }),
    ) } };
  }

  private async use<T>(profile: string, operation: (session: OracleSession) => Promise<T>): Promise<T> {
    try { return await this.sessions.withSession(profile, operation); }
    catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw describeOracleError(error);
    }
  }
}

function inputValue(cell: SourceCell | null, column: Column): string | null {
  if (cell?.error) throw new ConnectionError(cell.error);
  if (cell === null || cell.raw === '') {
    if (!column.nullable) throw new ConnectionError('La columna no admite NULL.');
    return null;
  }
  if (column.type === 'text' || column.type === 'clob') {
    const count = column.charUsed === 'C' ? Array.from(cell.text).length : Buffer.byteLength(cell.text);
    const limit = column.charUsed === 'C' ? column.charLength : column.byteLength;
    if (column.type === 'text' && limit !== undefined && count > limit) throw new ConnectionError('El texto excede la longitud de destino.');
    return cell.text;
  }
  let value = cell.raw.trim();
  if (column.type === 'date') value = value.replace(/\.0+$/, '');
  if (column.type === 'timestamp' && /^\d{4}-\d{2}-\d{2}$/.test(value)) value += 'T00:00:00';
  if (column.type === 'date' || column.type === 'timestamp') {
    const canonical = value.replace(' ', 'T');
    const seconds = canonical.slice(0, 19).padEnd(19, '0').replace(/^(\d{4}-\d{2}-\d{2})0+$/, '$1T00:00:00');
    const time = new Date(`${seconds}Z`);
    if (!Number.isFinite(time.valueOf()) || time.toISOString().slice(0, 19) !== seconds || seconds.startsWith('0000')) {
      throw new ConnectionError('Fecha u hora no válida.');
    }
  }
  return value;
}

function checkNumber(bound: OracleBatchValue, column: Column): void {
  if (column.type !== 'number' || column.precision == null || column.scale == null || typeof bound !== 'string') return;
  const match = /^[+-]\d\.(\d+)E([+-]\d+)$/.exec(bound);
  if (!match) return;
  const exponent = Number(match[2]);
  const fraction = match[1].replace(/0+$/, '').length;
  if (exponent >= column.precision - column.scale || exponent - fraction < -column.scale) {
    throw new ConnectionError('El número perdería precisión o excedería la escala de destino.');
  }
}

function valueBytes(value: OracleBatchValue): number {
  return typeof value === 'string' ? Buffer.byteLength(value) : Buffer.isBuffer(value) ? value.length : 8;
}

function* batches(rows: PreparedRow[], columns: Column[]): Generator<PreparedRow[]> {
  let cursor = 0;
  while (cursor < rows.length) {
    const batch: PreparedRow[] = [];
    let widths = columns.map(() => 1);
    while (cursor < rows.length && batch.length < batchSize) {
      const row = rows[cursor];
      const next = widths.map((width, index) => Math.max(width, valueBytes(row.binds[`v${index}`])));
      if (batch.length && next.reduce((total, width) => total + width, 0) * (batch.length + 1) > 2 * 1024 * 1024) break;
      widths = next;
      batch.push(row);
      cursor++;
    }
    yield batch;
  }
}

async function rollback(session: OracleSession, savepoint: string, options: { outFormat: number; maxRows: number; autoCommit: boolean }): Promise<void> {
  try { await session.execute(`ROLLBACK TO SAVEPOINT ${savepoint}`, {}, options); }
  catch { throw new ConnectionError('No se pudo revertir el lote. Revisa la sesión y ejecuta ROLLBACK antes de continuar.'); }
}
