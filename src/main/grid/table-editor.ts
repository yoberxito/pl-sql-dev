import { randomUUID } from 'node:crypto';
import type { CellChange, GridCommitResult, RowChange, TableColumn, TableGrid, TableRef, TableRow, TableValue } from '../../shared/grid';
import type { ConnectionManager } from '../connections/connection-manager';
import { closeResultSets, describeOracleError, oracleErrorCode, type OracleBinds, type OracleSession } from '../connections/oracle-driver';
import { ConnectionError } from '../connections/validation';
import { oracleMessage } from '../errors';
import { ResultCursor } from '../result-cursor';
import type { LockedSelect } from './table-ref';
import * as metadata from './metadata';
import { category, closeLob, isLob, lobLimit, previewLimit, projection, quoteIdentifier, readLob, valueBind, type GridConstants } from './values';

interface TableInfo { objectId: number; lastDdl: string; owner: string; name: string; rowidAllowed: 'Y' | 'N' }
interface ColumnInfo { name: string; oracleType: string; nullable: 'Y' | 'N'; virtual: 'YES' | 'NO'; columnId: number | null }
interface LockedRows { select: LockedSelect; binds: OracleBinds }
interface Snapshot {
  profile: string;
  session: OracleSession;
  table: TableInfo;
  grid: TableGrid;
  keyPositions: number[];
  rowids: Map<string, string>;
  locked?: LockedRows;
  applied?: boolean;
  cursor?: ResultCursor<TableRow>;
}
const maxRows = 200;
const maxSnapshots = 8;

export class TableEditor {
  private readonly snapshots = new Map<string, Snapshot>();
  constructor(private readonly sessions: Pick<ConnectionManager, 'withSession'>, private readonly driver: GridConstants & { BIND_OUT: number; NUMBER: unknown }) {}

  open(profile: string, ref: TableRef): Promise<TableGrid> {
    return this.use(profile, async session => (await this.load(profile, session, ref))!);
  }

  openLocked(profile: string, session: OracleSession, select: LockedSelect, binds: OracleBinds, cancelled: () => boolean): Promise<TableGrid | undefined> {
    return this.load(profile, session, select.table, { select, binds }, cancelled);
  }

  refresh(id: string): Promise<TableGrid> {
    const snapshot = this.snapshots.get(id);
    const locked = snapshot?.locked;
    if (!snapshot || !locked) throw new ConnectionError('Vuelve a ejecutar la consulta para recuperar sus filas.');
    return this.use(snapshot.profile, async session => {
      if (session !== snapshot.session || this.snapshots.get(id) !== snapshot) {
        throw new ConnectionError('La sesión o la tabla cambiaron. Vuelve a ejecutar la consulta.');
      }
      await this.stop(snapshot);
      const refreshed = await this.load(snapshot.profile, session, locked.select.table, locked, undefined, snapshot.table);
      if (!refreshed) throw new ConnectionError('La tabla dejó de admitir edición. Vuelve a ejecutar la consulta.');
      this.snapshots.delete(id);
      return refreshed;
    });
  }

  expand(id: string, confirmed: boolean): Promise<TableGrid> {
    const snapshot = this.snapshots.get(id);
    if (!snapshot || snapshot.applied) throw new ConnectionError('Actualiza la grilla antes de recorrer el resultado completo.');
    if (snapshot.locked && !confirmed) throw new ConnectionError('Confirma la carga completa de FOR UPDATE.');
    return this.use(snapshot.profile, async session => {
      if (session !== snapshot.session || this.snapshots.get(id) !== snapshot || snapshot.applied) {
        throw new ConnectionError('La sesión o la tabla cambiaron. Vuelve a ejecutar la consulta.');
      }
      if (snapshot.cursor || !snapshot.grid.truncated) return snapshot.grid;
      const expanded = await this.load(snapshot.profile, session, snapshot.locked?.select.table ?? snapshot.table,
        snapshot.locked, undefined, snapshot.table, true);
      if (!expanded) throw new ConnectionError('La consulta dejó de admitir carga continua.');
      this.snapshots.delete(id);
      return expanded;
    });
  }

  more(id: string) {
    const snapshot = this.snapshots.get(id);
    if (!snapshot?.cursor) throw new ConnectionError('Actualiza la grilla para volver a cargar más filas.');
    return this.use(snapshot.profile, async session => {
      if (session !== snapshot.session || this.snapshots.get(id) !== snapshot || !snapshot.cursor) {
        throw new ConnectionError('La sesión de la grilla cambió. Vuelve a ejecutar la consulta.');
      }
      try {
        const page = await snapshot.cursor.read(100, 600_000);
        snapshot.grid.rows.push(...page.rows);
        snapshot.grid.truncated = page.more || !!page.limited;
        if (!page.more) await this.stop(snapshot);
        return page;
      } catch (error) {
        await this.stop(snapshot);
        throw error;
      }
    });
  }

  async closeResults(id: string): Promise<void> {
    const snapshot = this.snapshots.get(id);
    if (!snapshot?.cursor) return;
    await this.use(snapshot.profile, async session => {
      if (session === snapshot.session) await this.stop(snapshot);
    }).catch(() => undefined);
  }

  private async stop(snapshot: Snapshot): Promise<void> {
    const cursor = snapshot.cursor;
    snapshot.cursor = undefined;
    snapshot.grid.streaming = false;
    await cursor?.close();
  }

  private async load(profile: string, session: OracleSession, ref: TableRef, locked?: LockedRows,
    cancelled = () => false, expected?: TableInfo, continuous = false): Promise<TableGrid | undefined> {
    const table = locked ? await this.resolveLockedTable(session, ref) : await this.table(session, ref);
    if (!table || cancelled()) return undefined;
    if (expected && (expected.objectId !== table.objectId || expected.lastDdl !== table.lastDdl)) {
      throw new ConnectionError('La consulta ahora apunta a otro objeto o a una tabla que cambió. Vuelve a ejecutarla.');
    }
    const binds = { owner: table.owner, name: table.name };
    const dictionaryColumns = await this.dictionary<ColumnInfo>(session, metadata.tableColumns, binds, 1001);
    const rawColumns = locked ? dictionaryColumns.filter(column => column.columnId !== null) : dictionaryColumns;
    const keys = await this.dictionary<{ name: string }>(session, metadata.primaryKey, binds, 1001);
    if (!rawColumns.length || rawColumns.length > 1000) {
      if (locked) return undefined;
      throw new ConnectionError('No se pudieron verificar las columnas de la tabla.');
    }
    const keyNames = new Set(keys.map(key => key.name));
    const columns: TableColumn[] = rawColumns.map(column => {
      const type = category(column.oracleType);
      return { name: column.name, oracleType: column.oracleType, type, writable: type !== 'other' && column.virtual === 'NO',
        key: keyNames.has(column.name), nullable: column.nullable === 'Y' };
    });
    const keyPositions = keys.map(key => columns.findIndex(column => column.name === key.name));
    if (keys.length && keyPositions.some(index => index < 0 || ['other', 'clob', 'blob'].includes(columns[index].type))) {
      if (locked) return undefined;
      throw new ConnectionError('No se puede verificar la clave primaria de esta tabla.');
    }
    const identity = keys.length ? 'PK' : 'ROWID';
    if (identity === 'ROWID' && table.rowidAllowed !== 'Y') {
      if (locked) return undefined;
      throw new ConnectionError('La tabla no tiene una clave primaria ni ROWID físico verificable.');
    }
    if (cancelled()) return undefined;
    const grid: TableGrid = { id: randomUUID(), owner: table.owner, name: table.name, columns, rows: [], identity, truncated: false };
    // Keep the user's filter and lock mode on the same OCI session.
    let capBind = 'cap';
    while (Object.hasOwn(locked?.binds ?? {}, capBind.toUpperCase())) capBind += '_';
    const predicate = locked?.select.predicate;
    const alias = locked?.select.alias ?? (locked && ref.name !== table.name ? quoteIdentifier(ref.name) : undefined);
    const from = qualified(table) + (alias ? ` ${alias}` : '');
    const filters = [continuous ? undefined : `ROWNUM <= :${capBind}`, predicate ? `(\n${predicate}\n)` : undefined].filter(Boolean);
    const query = `SELECT ${this.projections(columns)}${identity === 'ROWID' ? ', ROWIDTOCHAR(ROWID)' : ''} FROM ${from}`
      + (filters.length ? ` WHERE ${filters.join(' AND ')}` : '') + (locked ? ` ${locked.select.lock}` : '');
    const batchSize = 25;
    const result = await session.execute<unknown[]>(query, continuous ? locked?.binds ?? {} : { ...locked?.binds, [capBind]: maxRows + 1 },
      { ...this.options(continuous ? 0 : maxRows + 1), resultSet: true, prefetchRows: 0, fetchArraySize: batchSize });
    const rowids = new Map<string, string>();
    const decode = async (values: unknown[]): Promise<TableRow> => {
      const row = await materialize(values, columns);
      if (keyPositions.some(index => row.values[index] === null || row.unavailable.includes(index))) {
        throw new ConnectionError('La consulta devolvió una clave de fila que no se puede comprobar.');
      }
      if (identity === 'ROWID') {
        const rowid = values[columns.length];
        if (typeof rowid !== 'string' || !rowid) throw new ConnectionError('Oracle no devolvió un ROWID físico válido.');
        rowids.set(row.id, rowid);
      }
      return row;
    };
    let cursor: ResultCursor<TableRow> | undefined;
    let budget = 600_000;
    try {
      if (continuous) {
        if (!result.resultSet) throw new ConnectionError('Oracle no devolvió un cursor para la carga continua.');
        const reader = new ResultCursor(result.resultSet, async batch => {
          try {
            const rows: TableRow[] = [];
            for (const values of batch) rows.push(await decode(values));
            return rows;
          }
          finally { await releaseLobs(batch); }
        });
        const page = await reader.read(maxRows, budget, cancelled);
        grid.rows = page.rows;
        grid.streaming = grid.truncated = page.more;
        if (page.more) cursor = reader;
      } else {
        let batch = result.resultSet ? await result.resultSet.getRows(batchSize) : result.rows ?? [];
        while (batch.length) {
          try {
            for (const values of batch) {
              if (cancelled()) break;
              if (grid.rows.length >= maxRows) { grid.truncated = true; break; }
              const row = await decode(values);
              budget -= row.values.reduce((total, value) => total + Buffer.byteLength(value ?? '') + 4, 0);
              if (budget < 0) { grid.truncated = true; break; }
              grid.rows.push(row);
            }
          } finally {
            await releaseLobs(batch);
          }
          if (!result.resultSet || grid.truncated || cancelled() || batch.length < batchSize) break;
          batch = await result.resultSet.getRows(batchSize);
        }
      }
    } finally {
      if (!cursor) await closeResultSets(result);
    }
    if (cancelled()) return undefined;
    if (this.snapshots.size >= maxSnapshots) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest) {
        void this.closeResults(oldest);
        this.snapshots.delete(oldest);
      }
    }
    this.snapshots.set(grid.id, { profile, session, table, grid, keyPositions, rowids, locked, cursor });
    return grid;
  }

  async apply(id: string, changes: RowChange[], confirmed: boolean): Promise<number> {
    return (await this.applyBatch(id, changes, confirmed, false)).applied;
  }

  applyAndCommit(id: string, changes: RowChange[], confirmed: boolean): Promise<GridCommitResult> {
    return this.applyBatch(id, changes, confirmed, true);
  }

  private applyBatch(id: string, changes: RowChange[], confirmed: boolean, commit: boolean): Promise<GridCommitResult> {
    if (!confirmed) throw new ConnectionError('Confirma los cambios de la vista previa.');
    const snapshot = this.snapshots.get(id);
    if (!snapshot || snapshot.applied) throw new ConnectionError('La edición venció. Actualiza la grilla.');
    return this.use(snapshot.profile, async session => {
      if (session !== snapshot.session || this.snapshots.get(id) !== snapshot || snapshot.applied) {
        throw new ConnectionError('La sesión o la tabla cambiaron. Actualiza la grilla.');
      }
      await this.stop(snapshot);
      const actual = await this.table(session, snapshot.table);
      if (actual.objectId !== snapshot.table.objectId || actual.lastDdl !== snapshot.table.lastDdl) throw new ConnectionError('La tabla se recreó. Vuelve a abrirla.');
      const operations = this.prepare(snapshot, changes);
      const savepoint = `SSG_${randomUUID().replaceAll('-', '').slice(0, 22)}`;
      await this.query(session, `SAVEPOINT ${savepoint}`, {}, 1);
      try {
        for (const operation of operations) {
          if (operation.row) {
            const where = this.identity(snapshot, operation.row);
            const sql = `SELECT ${this.projections(snapshot.grid.columns)} FROM ${qualified(snapshot.table)} WHERE ${where.sql} FOR UPDATE NOWAIT`;
            const raw = await this.query(session, sql, where.binds, 2);
            try {
              if (raw.length !== 1) throw new ConnectionError('La fila ya no existe o su identidad cambió.');
              const current = await materialize(raw[0], snapshot.grid.columns);
              if (operation.row.values.some((value, index) => !operation.row!.unavailable.includes(index)
                && (current.unavailable.includes(index) || value !== current.values[index]))) {
                throw new ConnectionError('La fila cambió en Oracle. Actualiza la tabla y revisa los cambios.');
              }
            } finally {
              await releaseLobs(raw);
            }
          }
          const result = await session.execute(operation.sql, operation.binds, this.options(1));
          if (result.rowsAffected !== 1) throw new ConnectionError('La operación no afectó exactamente una fila.');
        }
      } catch (error) {
        try {
          await this.query(session, `ROLLBACK TO SAVEPOINT ${savepoint}`, {}, 1);
        } catch {
          throw new ConnectionError('Oracle no pudo revertir el lote. Revisa la sesión y ejecuta ROLLBACK antes de continuar.');
        }
        throw error;
      }
      if (snapshot.locked) snapshot.applied = true;
      else this.snapshots.delete(id);
      if (commit) {
        try {
          await session.commit();
        } catch (error) {
          return { applied: operations.length, commitError: oracleMessage(error) };
        }
      }
      return { applied: operations.length };
    });
  }

  private prepare(snapshot: Snapshot, changes: RowChange[]): Array<{ sql: string; binds: OracleBinds; row?: TableRow }> {
    const rows = new Set<string>();
    const target = qualified(snapshot.table);
    return changes.map(change => {
      if (change.action === 'insert') {
        const fields = this.fields(snapshot, change.values);
        return { sql: `INSERT INTO ${target} (${fields.map(item => item.column).join(', ')}) VALUES (${fields.map(item => item.expression).join(', ')})`,
          binds: Object.fromEntries(fields.map(item => [item.bindName, item.bind])) };
      }
      const row = snapshot.grid.rows.find(candidate => candidate.id === change.row);
      if (!row || rows.has(row.id)) throw new ConnectionError('La solicitud contiene una fila desconocida o duplicada.');
      rows.add(row.id);
      const identity = this.identity(snapshot, row);
      if (change.action === 'delete') {
        if (!row.deletable) throw new ConnectionError('Los valores de la fila no se pueden verificar para eliminarla.');
        return { row, sql: `DELETE FROM ${target} WHERE ${identity.sql}`, binds: identity.binds };
      }
      const fields = this.fields(snapshot, change.values, row);
      return { row, sql: `UPDATE ${target} SET ${fields.map(item => `${item.column}=${item.expression}`).join(', ')} WHERE ${identity.sql}`,
        binds: { ...identity.binds, ...Object.fromEntries(fields.map(item => [item.bindName, item.bind])) } };
    });
  }

  private fields(snapshot: Snapshot, values: CellChange[], row?: TableRow) {
    const used = new Set<number>();
    return values.map(({ column: index, value }) => {
      const column = snapshot.grid.columns[index];
      if (!column?.writable || used.has(index) || (row && (column.key || row.unavailable.includes(index)))) {
        throw new ConnectionError('La edición incluye una columna de solo lectura o duplicada.');
      }
      if (value === null && !column.nullable) throw new ConnectionError(`${column.name} no admite NULL.`);
      used.add(index);
      const bindName = `v${index}`;
      return { column: quoteIdentifier(column.name), bindName, ...valueBind(column.type, bindName, value, this.driver) };
    });
  }

  private identity(snapshot: Snapshot, row: TableRow): { sql: string; binds: OracleBinds } {
    if (snapshot.grid.identity === 'ROWID') return { sql: 'ROWID=CHARTOROWID(:rid)', binds: { rid: snapshot.rowids.get(row.id)! } };
    const binds: OracleBinds = {};
    const clauses = snapshot.keyPositions.map((index, position) => {
      const column = snapshot.grid.columns[index];
      const key = `k${position}`;
      const { expression, bind } = valueBind(column.type, key, row.values[index], this.driver);
      binds[key] = bind;
      return `${quoteIdentifier(column.name)}=${expression}`;
    });
    return { sql: clauses.join(' AND '), binds };
  }

  private projections(columns: TableColumn[]): string {
    return columns.map(column => projection(column.name, column.type)).join(', ');
  }

  private async resolveLockedTable(session: OracleSession, ref: TableRef): Promise<TableInfo | undefined> {
    const direct = await this.findTable(session, ref);
    if (direct) return direct;
    const output = { dir: this.driver.BIND_OUT, type: this.driver.STRING, maxSize: 512 };
    const reference = ref.owner ? qualified({ owner: ref.owner, name: ref.name }) : quoteIdentifier(ref.name);
    let resolved: Record<string, unknown> | undefined;
    try {
      const result = await session.execute(metadata.resolveRelation, {
        reference, owner: output, name: output, databaseLink: output,
        objectId: { dir: this.driver.BIND_OUT, type: this.driver.NUMBER },
      }, this.options(1));
      resolved = result.outBinds;
    } catch (error) {
      if (['ORA-00942', 'ORA-01031', 'ORA-01775', 'ORA-04043', 'ORA-06550'].includes(oracleErrorCode(error) ?? '')) return undefined;
      throw error;
    }
    if (!resolved || resolved.databaseLink || typeof resolved.objectId !== 'number'
      || typeof resolved.owner !== 'string' || typeof resolved.name !== 'string') return undefined;
    const table = await this.findTable(session, { owner: resolved.owner, name: resolved.name });
    return table?.objectId === resolved.objectId ? table : undefined;
  }

  private async findTable(session: OracleSession, ref: TableRef): Promise<TableInfo | undefined> {
    const [table] = await this.dictionary<TableInfo>(session, metadata.heapTable, { owner: ref.owner ?? '', name: ref.name }, 1);
    return table;
  }

  private async table(session: OracleSession, ref: TableRef): Promise<TableInfo> {
    const table = await this.findTable(session, ref);
    if (!table) throw new ConnectionError('El objeto no es una tabla local editable o no es visible para esta sesión.');
    return table;
  }

  private async dictionary<Row>(session: OracleSession, sql: string, binds: OracleBinds, max: number): Promise<Row[]> {
    const result = await session.execute<Row>(sql, binds, { ...this.options(max), outFormat: this.driver.OUT_FORMAT_OBJECT });
    return result.rows ?? [];
  }

  private async query(session: OracleSession, sql: string, binds: OracleBinds, max: number): Promise<unknown[][]> {
    return (await session.execute<unknown[]>(sql, binds, this.options(max))).rows ?? [];
  }

  private options(maxRows: number) {
    return { outFormat: this.driver.OUT_FORMAT_ARRAY, maxRows, autoCommit: false };
  }

  private async use<T>(profile: string, work: (session: OracleSession) => Promise<T>): Promise<T> {
    try {
      return await this.sessions.withSession(profile, work);
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw describeOracleError(error);
    }
  }
}

function qualified(table: Pick<TableInfo, 'owner' | 'name'>): string {
  return `${quoteIdentifier(table.owner)}.${quoteIdentifier(table.name)}`;
}

async function materialize(raw: unknown[], columns: TableColumn[]): Promise<TableRow> {
  const values: TableValue[] = [];
  const unavailable: number[] = [];
  for (const [index, column] of columns.entries()) {
    const value = raw[index];
    let visible: TableValue;
    if (isLob(value)) {
      if (value.length > lobLimit) {
        await closeLob(value);
        visible = `[${column.oracleType} · superior a 8 KiB]`;
        unavailable.push(index);
      } else {
        visible = await readLob(value);
        if (column.type === 'clob' && visible !== null && Buffer.byteLength(visible) > lobLimit) {
          visible = '[CLOB · superior a 8 KiB]';
          unavailable.push(index);
        }
      }
    } else if (Buffer.isBuffer(value)) {
      visible = value.subarray(0, lobLimit).toString('hex').toUpperCase();
      if (value.length > lobLimit) unavailable.push(index);
    } else if (value === null || value === undefined) {
      visible = null;
    } else {
      visible = String(value);
      if (column.type === 'other' || visible.length > previewLimit && column.type !== 'clob' && column.type !== 'blob') {
        visible = visible.slice(0, previewLimit);
        unavailable.push(index);
      }
    }
    values.push(visible);
  }
  return { id: randomUUID(), values, unavailable, deletable: unavailable.length === 0 };
}

async function releaseLobs(rows: unknown[][]): Promise<void> {
  for (const row of rows) {
    for (const value of row) if (isLob(value) && !value.closed) await closeLob(value).catch(() => undefined);
  }
}
