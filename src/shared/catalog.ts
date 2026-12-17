import type { ConnectionResult } from './connections';

export const OBJECT_KINDS = [
  'TABLE', 'VIEW', 'PACKAGE', 'PROCEDURE', 'FUNCTION', 'SEQUENCE', 'TRIGGER', 'INDEX', 'SYNONYM',
  'MATERIALIZED VIEW', 'TYPE', 'TYPE BODY', 'JAVA SOURCE', 'LIBRARY', 'DIRECTORY', 'CLUSTER', 'JOB', 'PROGRAM', 'SCHEDULE',
] as const;

export type ObjectKind = typeof OBJECT_KINDS[number];

export const CATALOG_CHANNELS = {
  schemas: 'catalog:schemas',
  complete: 'catalog:complete',
  objects: 'catalog:objects',
  search: 'catalog:search',
  describe: 'catalog:describe',
  ddl: 'catalog:ddl',
} as const;

export interface ObjectRef {
  owner: string;
  name: string;
  kind: ObjectKind;
}

export interface CatalogObject extends ObjectRef {
  status: string;
}

export interface CatalogPage<T> {
  items: T[];
  nextOffset: number | null;
}

export interface CatalogColumn {
  name: string;
  dataType: string;
  typeOwner: string | null;
  length: number;
  charLength: number | null;
  charSemantics: 'C' | 'B' | null;
  precision: number | null;
  scale: number | null;
  nullable: 'Y' | 'N';
}

export interface CatalogConstraint {
  name: string;
  type: string;
  status: string;
  column: string | null;
  referencedOwner: string | null;
  referencedTable: string | null;
  referencedKey: string | null;
  referencedColumn: string | null;
}

export interface CatalogIndex {
  owner: string;
  name: string;
  tableOwner: string;
  tableName: string;
  type: string;
  uniqueness: string;
  column: string | null;
  direction: string | null;
}

export interface ObjectDescription {
  object: CatalogObject;
  columns: CatalogColumn[];
  constraints: CatalogConstraint[];
  indexes: CatalogIndex[];
}

export interface CatalogApi {
  complete(connectionId: string, request: CompletionRequest): Promise<ConnectionResult<CatalogCompletion[]>>;
  schemas(connectionId: string, offset: number): Promise<ConnectionResult<CatalogPage<string>>>;
  objects(connectionId: string, owner: string, kind: ObjectKind, offset: number): Promise<ConnectionResult<CatalogPage<CatalogObject>>>;
  search(connectionId: string, text: string, offset: number): Promise<ConnectionResult<CatalogPage<CatalogObject>>>;
  describe(connectionId: string, object: ObjectRef): Promise<ConnectionResult<ObjectDescription>>;
  ddl(connectionId: string, object: ObjectRef): Promise<ConnectionResult<string>>;
}

export interface CompletionRequest {
  prefix: string;
  owner?: string;
  table?: string;
}

export interface CatalogCompletion {
  name: string;
  owner: string;
  kind: 'TABLE' | 'VIEW' | 'COLUMN';
}
