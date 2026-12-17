import type {
  CatalogColumn, CatalogCompletion, CatalogConstraint, CatalogIndex, CatalogObject, CatalogPage,
  CompletionRequest, ObjectDescription, ObjectKind, ObjectRef,
} from '../../shared/catalog';
import type { ConnectionManager } from '../connections/connection-manager';
import { describeOracleError, oracleErrorCode, type OracleBinds, type OracleSession } from '../connections/oracle-driver';
import { ConnectionError } from '../connections/validation';
import * as queries from './queries';

const pageSize = 60;
const detailLimit = 10_000;
const ddlLimit = 1_000_000;
const schedulerKinds = new Set<ObjectKind>(['JOB', 'PROGRAM', 'SCHEDULE']);

interface DdlLob {
  readonly length: number;
  getData(): Promise<string>;
  close(): Promise<void>;
}

export class OracleCatalog {
  constructor(private readonly sessions: Pick<ConnectionManager, 'withSession'>, private readonly outFormat: number) {}

  complete(id: string, request: CompletionRequest): Promise<CatalogCompletion[]> {
    const binds = { prefix: request.prefix, owner: request.owner ?? '' };
    return this.run(id, session => request.table
      ? this.rows<CatalogCompletion>(session, queries.completionColumns, { ...binds, tableName: request.table }, 50)
      : this.rows<CatalogCompletion>(session, queries.completionTables, binds, 50));
  }

  async schemas(id: string, offset: number): Promise<CatalogPage<string>> {
    const page = await this.page<{ owner: string }>(id, queries.schemas, {}, offset);
    return { items: page.items.map(row => row.owner), nextOffset: page.nextOffset };
  }

  objects(id: string, owner: string, kind: ObjectKind, offset: number): Promise<CatalogPage<CatalogObject>> {
    return this.page<CatalogObject>(id, queries.objects, { owner, kind }, offset);
  }

  search(id: string, term: string, offset: number): Promise<CatalogPage<CatalogObject>> {
    return this.page<CatalogObject>(id, queries.search, { term }, offset);
  }

  describe(id: string, ref: ObjectRef): Promise<ObjectDescription> {
    return this.run(id, async session => {
      const object = await this.object(session, ref);
      const keys = { owner: ref.owner, name: ref.name };
      const tabular = ref.kind === 'TABLE' || ref.kind === 'VIEW' || ref.kind === 'MATERIALIZED VIEW';
      return {
        object,
        columns: tabular ? await this.details<CatalogColumn>(session, queries.columns, keys) : [],
        constraints: tabular ? await this.details<CatalogConstraint>(session, queries.constraints, keys) : [],
        indexes: ref.kind === 'TABLE'
          ? await this.details<CatalogIndex>(session, queries.tableIndexes, keys)
          : ref.kind === 'INDEX' ? await this.details<CatalogIndex>(session, queries.indexDetails, keys) : [],
      };
    });
  }

  ddl(id: string, ref: ObjectRef): Promise<string> {
    return this.run(id, async session => {
      await this.object(session, ref);
      try {
        const kind = schedulerKinds.has(ref.kind) ? 'PROCOBJ' : ref.kind.replaceAll(' ', '_');
        const [result] = await this.rows<{ ddl: DdlLob | null }>(session, queries.ddl, { ...ref, kind }, 1);
        const lob = result?.ddl;
        if (!lob) throw new ConnectionError('Oracle no devolvió DDL para este objeto.');
        try {
          if (lob.length > ddlLimit) throw new ConnectionError('El DDL supera el límite de visualización.');
          const text = await lob.getData();
          if (text.length > ddlLimit) throw new ConnectionError('El DDL supera el límite de visualización.');
          return text;
        } finally {
          await lob.close();
        }
      } catch (error) {
        const code = oracleErrorCode(error);
        if (code === 'ORA-31603' || code === 'ORA-01031' || code === 'ORA-06550') {
          throw new ConnectionError(`DBMS_METADATA no pudo mostrar el DDL con los permisos de esta sesión (${code}).`);
        }
        throw error;
      }
    });
  }

  private page<Row>(id: string, sql: string, binds: OracleBinds, offset: number): Promise<CatalogPage<Row>> {
    return this.run(id, async session => {
      const rows = await this.rows<Row & { catalogRow: number }>(
        session, queries.paginate(sql), { ...binds, pageStart: offset, upperBound: offset + pageSize + 1 }, pageSize + 1,
      );
      return {
        items: rows.slice(0, pageSize).map(({ catalogRow: _position, ...row }) => row as Row),
        nextOffset: rows.length > pageSize ? offset + pageSize : null,
      };
    });
  }

  private async object(session: OracleSession, ref: ObjectRef): Promise<CatalogObject> {
    const [object] = await this.rows<CatalogObject>(session, queries.objectInfo, { ...ref }, 1);
    if (!object) throw new ConnectionError('El objeto no es visible para esta sesión o ya no existe.');
    return object;
  }

  private async details<Row>(session: OracleSession, sql: string, binds: OracleBinds): Promise<Row[]> {
    const rows = await this.rows<Row>(session, sql, binds, detailLimit + 1);
    if (rows.length > detailLimit) throw new ConnectionError('La descripción supera el límite de visualización.');
    return rows;
  }

  private async rows<Row>(session: OracleSession, sql: string, binds: OracleBinds, maxRows: number): Promise<Row[]> {
    const result = await session.execute<Row>(sql, binds, { outFormat: this.outFormat, maxRows });
    return result.rows ?? [];
  }

  private async run<T>(id: string, work: (session: OracleSession) => Promise<T>): Promise<T> {
    try {
      return await this.sessions.withSession(id, work);
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw describeOracleError(error);
    }
  }
}
