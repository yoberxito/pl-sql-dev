import type { CatalogPage } from './catalog';
import type { ConnectionResult } from './connections';
import type { SqlSource } from './execution';
import type { PlsqlRef } from './plsql';

export const TOOL_CHANNELS = {
  explain: 'tools:explain', source: 'tools:source', sessions: 'tools:sessions', compare: 'tools:compare',
  history: 'tools:history', clearHistory: 'tools:clear-history', favorites: 'tools:favorites',
  saveFavorite: 'tools:save-favorite', removeFavorite: 'tools:remove-favorite',
} as const;

export interface DbmsOutput {
  lines: string[];
  truncated?: boolean;
  message?: string;
}

export interface HistoryEntry {
  id: number;
  profile: string;
  sql: string;
  date: number;
  elapsedMs: number;
  status: 'ok' | 'error' | 'cancelled';
}

export interface Favorite {
  id: number;
  name: string;
  sql: string;
}

export interface SourceHit extends PlsqlRef {
  line: number;
  snippet: string;
}

export interface TableLocation {
  profile: string;
  owner: string;
  name: string;
}

export interface StructureDifference {
  kind: 'Columna' | 'Restricción' | 'Índice';
  name: string;
  left: string | null;
  right: string | null;
}

export interface SessionRow {
  sid: number;
  serial: number;
  username: string;
  status: string;
  machine: string | null;
  program: string | null;
  sqlId: string | null;
  event: string | null;
  blockedBy: number | null;
  seconds: number;
}

export interface ToolsApi {
  explain(profile: string, source: SqlSource): Promise<ConnectionResult<string[]>>;
  source(profile: string, text: string, owner: string, offset: number): Promise<ConnectionResult<CatalogPage<SourceHit>>>;
  sessions(profile: string, activeOnly: boolean, offset: number): Promise<ConnectionResult<CatalogPage<SessionRow>>>;
  compare(left: TableLocation, right: TableLocation): Promise<ConnectionResult<StructureDifference[]>>;
  history(text: string, offset: number): Promise<ConnectionResult<CatalogPage<HistoryEntry>>>;
  clearHistory(confirmed?: boolean): Promise<ConnectionResult<void>>;
  favorites(text: string, offset: number): Promise<ConnectionResult<CatalogPage<Favorite>>>;
  saveFavorite(id: number | null, name: string, sql: string): Promise<ConnectionResult<Favorite>>;
  removeFavorite(id: number, confirmed?: boolean): Promise<ConnectionResult<void>>;
}
