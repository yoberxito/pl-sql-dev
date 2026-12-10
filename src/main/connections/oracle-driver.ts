import type { ConnectionSettings } from '../../shared/connections';
import { listTnsAliases, tnsConfigDirectory } from './tns';
import { ConnectionError, describeOracleError } from '../errors';
export { describeOracleError, oracleErrorCode } from '../errors';

export interface OracleBind {
  dir: number;
  type: unknown;
  val?: string | number | Buffer | null;
  maxSize?: number;
  maxArraySize?: number;
}

export type OracleBinds = Record<string, string | number | null | OracleBind>;

export interface OracleResultSet<Row> {
  getRows(count: number): Promise<Row[]>;
  close(): Promise<void>;
}

export interface OracleExecuteOptions {
  outFormat: number;
  maxRows: number;
  autoCommit?: boolean;
  resultSet?: boolean;
  fetchArraySize?: number;
  prefetchRows?: number;
}

export interface OracleExecuteResult<Row> {
  resultSet?: OracleResultSet<Row>;
  implicitResults?: OracleResultSet<unknown[]>[];

  rows?: Row[];
  rowsAffected?: number;
  metaData?: Array<{ name: string }>;
  outBinds?: Record<string, unknown>;
  warning?: unknown;
}

export async function closeResultSets(result: OracleExecuteResult<unknown>): Promise<void> {
  const cursors = new Set<OracleResultSet<unknown>>(result.implicitResults ?? []);
  if (result.resultSet) cursors.add(result.resultSet);
  for (const cursor of cursors) await cursor.close().catch(() => undefined);
}

export type OracleBatchValue = string | number | Buffer | null;

export interface OracleBatchOptions {
  autoCommit: boolean;
  batchErrors: boolean;
  bindDefs: Record<string, { type: unknown; maxSize?: number }>;
}

export interface OracleBatchResult {
  rowsAffected?: number;
  batchErrors?: Array<{ offset: number; code?: string; message: string }>;
}

export interface OracleSession {
  executeMany(sql: string, binds: Array<Record<string, OracleBatchValue>>, options: OracleBatchOptions): Promise<OracleBatchResult>;
  execute<Row>(
    sql: string, binds: OracleBinds, options: OracleExecuteOptions,
  ): Promise<OracleExecuteResult<Row>>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  break(): Promise<void>;
  close(): Promise<void>;
}

export interface OracleDriver {
  readonly thin: boolean;
  initOracleClient(options: { libDir?: string; configDir?: string }): void;
  getConnection(options: { user: string; password: string; connectString: string }): Promise<OracleSession>;
}

export class ThickOracle {
  private initializedDirectory?: string;
  private configDirectory?: string;

  constructor(private readonly driver: OracleDriver) {}

  tnsAliases(clientDirectory: string): string[] {
    return listTnsAliases(this.initializedDirectory === undefined ? tnsConfigDirectory(clientDirectory) : this.configDirectory);
  }

  async open(profile: ConnectionSettings, password: string): Promise<OracleSession> {
    if (this.initializedDirectory !== undefined && profile.clientDirectory !== this.initializedDirectory) {
      throw new ConnectionError('En esta ejecución ya se cargó otro Oracle Client. Reinicia SQL Studio para cambiar la carpeta.');
    }

    try {
      if (this.initializedDirectory === undefined) {
        const configDir = tnsConfigDirectory(profile.clientDirectory);
        this.driver.initOracleClient({
          ...(profile.clientDirectory ? { libDir: profile.clientDirectory } : {}),
          ...(configDir ? { configDir } : {}),
        });
        if (this.driver.thin) throw new ConnectionError('No se pudo activar el modo Thick.');
        this.initializedDirectory = profile.clientDirectory;
        this.configDirectory = configDir;
      }

      return await this.driver.getConnection({
        user: profile.username,
        password,
        connectString: profile.target === 'tns' && profile.tnsAlias ? profile.tnsAlias : buildDescriptor(profile),
      });
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw describeOracleError(error);
    }
  }
}

function buildDescriptor(profile: ConnectionSettings): string {
  const destination = profile.target === 'sid'
    ? `(SID=${profile.sid})`
    : `(SERVICE_NAME=${profile.serviceName})`;

  return '(DESCRIPTION=(CONNECT_TIMEOUT=10)(TRANSPORT_CONNECT_TIMEOUT=5)(RETRY_COUNT=0)'
    + `(ADDRESS=(PROTOCOL=TCP)(HOST=${profile.host})(PORT=${profile.port}))`
    + `(CONNECT_DATA=${destination}))`;
}
