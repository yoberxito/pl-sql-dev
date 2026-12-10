import { randomBytes } from 'node:crypto';
import type { CatalogPage, ObjectDescription } from '../../shared/catalog';
import type { SqlSource } from '../../shared/execution';
import type { SessionRow, SourceHit, StructureDifference, TableLocation } from '../../shared/tools';
import type { OracleCatalog } from '../catalog/oracle-catalog';
import { paginate } from '../catalog/queries';
import type { ConnectionManager } from '../connections/connection-manager';
import { describeOracleError, oracleErrorCode, type OracleBinds, type OracleSession } from '../connections/oracle-driver';
import { ConnectionError, oracleMessage } from '../errors';
import { parseSource } from '../execution/script';

export const displayPlan = `SELECT plan_table_output AS "line" FROM TABLE(SYS.DBMS_XPLAN.DISPLAY('PLAN_TABLE', :statementId, 'TYPICAL'))`;
export const sourceSearch = paginate(`
  SELECT owner AS "owner", name AS "name", type AS "kind", line AS "line",
         SUBSTR(text, GREATEST(1, INSTR(UPPER(text), UPPER(:term))-70), 300) AS "snippet"
  FROM sys.all_source
  WHERE type IN ('PACKAGE','PACKAGE BODY','PROCEDURE','FUNCTION','TRIGGER')
    AND (:owner IS NULL OR owner=:owner)
    AND INSTR(UPPER(text), UPPER(:term)) > 0
  ORDER BY owner, name, type, line`);
export const sessionMonitor = paginate(`
  SELECT sid AS "sid", serial# AS "serial", username AS "username", status AS "status",
         machine AS "machine", program AS "program", sql_id AS "sqlId", event AS "event",
         blocking_session AS "blockedBy", last_call_et AS "seconds"
  FROM sys.v_$session
  WHERE type='USER' AND username IS NOT NULL AND (:activeOnly=0 OR status='ACTIVE')
  ORDER BY sid, serial#`);

export const columnDefaults = `
  SELECT column_name AS "name", data_default AS "value"
  FROM sys.all_tab_columns WHERE owner=:owner AND table_name=:name`;
export const checkConditions = `
  SELECT constraint_name AS "name", search_condition AS "value"
  FROM sys.all_constraints WHERE owner=:owner AND table_name=:name AND constraint_type='C'`;
export const indexExpressions = `
  SELECT index_owner AS "owner", index_name AS "name", column_position AS "position", column_expression AS "value"
  FROM sys.all_ind_expressions WHERE table_owner=:owner AND table_name=:name`;

interface DefinitionText { name: string; value: string | null; owner?: string; position?: number }
interface TableStructure {
  description: ObjectDescription;
  defaults: Map<string, string>;
  conditions: Map<string, string>;
  expressions: Map<string, string>;
}

const pageSize = 50;
const explainVerbs = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'MERGE']);

export class OracleTools {
  constructor(
    private readonly connections: Pick<ConnectionManager, 'withSession'>,
    private readonly catalog: Pick<OracleCatalog, 'describe'>,
    private readonly outFormat: number,
  ) {}

  async explain(profile: string, source: SqlSource): Promise<string[]> {
    const statements = parseSource(source);
    const statement = statements[0];
    if (statements.length !== 1 || !explainVerbs.has(statement.verb)) {
      throw new ConnectionError('Selecciona una única sentencia SELECT, WITH, INSERT, UPDATE, DELETE o MERGE.');
    }
    const token = 'STUDIO_' + randomBytes(10).toString('hex').toUpperCase();
    return this.run(profile, 'Explain Plan requiere PLAN_TABLE accesible y EXECUTE sobre SYS.DBMS_XPLAN', async session => {
      const options = { outFormat: this.outFormat, maxRows: 1001, autoCommit: false };
      await session.execute(`SAVEPOINT ${token}`, {}, options);
      try {
        const binds = Object.fromEntries(statement.bindNames.map(name => [name, null]));
        await session.execute(`EXPLAIN PLAN SET STATEMENT_ID = '${token}' INTO PLAN_TABLE FOR ${statement.text}`, binds, options);
        const result = await session.execute<{ line: string }>(displayPlan, { statementId: token }, options);
        const lines = result.rows?.map(row => row.line ?? '') ?? [];
        if (lines.length > 1000) throw new ConnectionError('El plan supera el límite de 1000 líneas.');
        return lines;
      } finally {
        try {
          await session.execute(`ROLLBACK TO SAVEPOINT ${token}`, {}, options);
        } catch (error) {
          const code = oracleErrorCode(error);
          throw new ConnectionError(`No se pudo limpiar el plan con el SAVEPOINT. Revisa la transacción de la sesión.${code ? ` (${code})` : ''}`);
        }
      }
    });
  }

  source(profile: string, term: string, owner: string, offset: number): Promise<CatalogPage<SourceHit>> {
    return this.run(profile, 'La búsqueda de fuente necesita acceso a SYS.ALL_SOURCE', session =>
      this.page<SourceHit>(session, sourceSearch, { term, owner: owner || null }, offset));
  }

  sessions(profile: string, activeOnly: boolean, offset: number): Promise<CatalogPage<SessionRow>> {
    return this.run(profile, 'El monitor necesita SELECT sobre SYS.V_$SESSION', session =>
      this.page<SessionRow>(session, sessionMonitor, { activeOnly: Number(activeOnly) }, offset));
  }

  async compare(left: TableLocation, right: TableLocation): Promise<StructureDifference[]> {
    const [a, b] = await Promise.all([this.structure(left), this.structure(right)]);
    const leftItems = structure(a);
    const rightItems = structure(b);
    return [...new Set([...leftItems.keys(), ...rightItems.keys()])].flatMap(key => {
      const l = leftItems.get(key);
      const r = rightItems.get(key);
      if (l?.detail === r?.detail) return [];
      const { kind, name } = (l ?? r)!;
      return [{ kind, name, left: l?.detail ?? null, right: r?.detail ?? null }];
    });
  }

  private async structure({ profile, owner, name }: TableLocation): Promise<TableStructure> {
    const description = await this.catalog.describe(profile, { kind: 'TABLE', owner, name });
    return this.run(profile, 'La comparación requiere acceso a los metadatos ALL_* de ambas tablas', async session => {
      const options = { outFormat: this.outFormat, maxRows: 10_001, autoCommit: false };
      const definitions = async (sql: string) => {
        const rows = (await session.execute<DefinitionText>(sql, { owner, name }, options)).rows ?? [];
        if (rows.length > 10_000) throw new ConnectionError('La tabla supera el límite de metadatos de comparación.');
        const values = new Map<string, string>();
        for (const row of rows) {
          const value = row.value?.trim();
          if (value) values.set(row.position == null ? row.name : JSON.stringify([row.owner, row.name, row.position]), value);
        }
        return values;
      };
      return { description, defaults: await definitions(columnDefaults), conditions: await definitions(checkConditions),
        expressions: await definitions(indexExpressions) };
    });
  }

  private async page<T>(session: OracleSession, sql: string, binds: OracleBinds, offset: number): Promise<CatalogPage<T>> {
    const result = await session.execute<T & { catalogRow: number }>(
      sql, { ...binds, pageStart: offset, upperBound: offset + pageSize + 1 },
      { outFormat: this.outFormat, maxRows: pageSize + 1, autoCommit: false },
    );
    const rows = result.rows ?? [];
    return {
      items: rows.slice(0, pageSize).map(({ catalogRow: _row, ...item }) => item as T),
      nextOffset: rows.length > pageSize ? offset + pageSize : null,
    };
  }

  private async run<T>(profile: string, privilege: string, work: (session: OracleSession) => Promise<T>): Promise<T> {
    try {
      return await this.connections.withSession(profile, work);
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      const code = oracleErrorCode(error);
      if (code === 'ORA-00942' || code === 'ORA-01031' || code === 'ORA-06550' || code === 'ORA-00904') {
        throw new ConnectionError(`${privilege} (${code}).`);
      }
      if (code && error instanceof Error) throw new ConnectionError(oracleMessage(error));
      throw describeOracleError(error);
    }
  }
}

function structure({ description: table, defaults, conditions, expressions }: TableStructure) {
  const entries = new Map<string, { kind: StructureDifference['kind']; name: string; detail: string }>();
  const add = (kind: StructureDifference['kind'], name: string, detail: string) => {
    const key = JSON.stringify([kind, name]);
    const previous = entries.get(key);
    entries.set(key, { kind, name, detail: previous ? previous.detail + '\n' + detail : detail });
  };
  for (const [index, column] of table.columns.entries()) {
    const type = column.typeOwner ? `${column.typeOwner}.${column.dataType}` : column.dataType;
    const size = column.charSemantics ? `(${column.charLength} ${column.charSemantics === 'C' ? 'CHAR' : 'BYTE'})`
      : column.precision != null ? `(${column.precision}${column.scale == null ? '' : `,${column.scale}`})` : '';
    const defaultValue = defaults.get(column.name);
    add('Columna', column.name,
      `#${index + 1} · ${type}${size} · ${column.length} bytes · ${column.nullable === 'Y' ? 'NULL' : 'NOT NULL'}`
      + (defaultValue ? `\nDEFAULT ${defaultValue}` : ''));
  }
  for (const constraint of table.constraints) {
    const reference = constraint.referencedTable
      ? [constraint.referencedOwner, constraint.referencedTable, constraint.referencedColumn].filter(Boolean).join('.')
      : constraint.referencedKey;
    add('Restricción', constraint.name,
      [constraint.type, constraint.status, constraint.column, reference, conditions.get(constraint.name)].filter(Boolean).join(' · '));
  }
  const positions = new Map<string, number>();
  for (const index of table.indexes) {
    const id = JSON.stringify([index.owner, index.name]);
    const position = (positions.get(id) ?? 0) + 1;
    positions.set(id, position);
    const expression = expressions.get(JSON.stringify([index.owner, index.name, position]));
    const label = index.owner === table.object.owner ? index.name : `${index.owner}.${index.name}`;
    add('Índice', label, [index.type, index.uniqueness, expression ?? index.column, index.direction].filter(Boolean).join(' · '));
  }
  return entries;
}
